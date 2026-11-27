import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
export class Store {
  constructor(file) {
    if (file !== ':memory:') mkdirSync(path.dirname(file), {recursive:true});
    this.db = new DatabaseSync(file); this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, provider_id TEXT NOT NULL, slug TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, state TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, lease_owner TEXT, lease_until INTEGER, attempts INTEGER NOT NULL DEFAULT 0, pr_number INTEGER, pr_url TEXT, head_sha TEXT, validation TEXT, error TEXT, progress TEXT, execution TEXT, thread_id TEXT, active_turn_id TEXT, phase_updated_at INTEGER, activity_at INTEGER, browser_closed_at INTEGER, cleanup_turn_completed_at INTEGER);
      UPDATE jobs SET state='approved' WHERE state='awaiting_review';
      DROP INDEX IF EXISTS one_active_provider;
      CREATE UNIQUE INDEX one_active_provider ON jobs(provider_id) WHERE state IN ('queued','researching','generating','reviewing','cleanup_pending','awaiting_review','approved','publishing','awaiting_merge');
      CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY, provider_id TEXT NOT NULL, job_id TEXT REFERENCES jobs(id), requester_id TEXT, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS published (provider_id TEXT PRIMARY KEY, slug TEXT NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL);
    `);
    for (const [name, type] of [['progress','TEXT'],['execution','TEXT'],['thread_id','TEXT'],['active_turn_id','TEXT'],['phase_updated_at','INTEGER'],['activity_at','INTEGER'],['browser_closed_at','INTEGER'],['cleanup_turn_completed_at','INTEGER'],['checkpoint','TEXT'],['recovery_count','INTEGER NOT NULL DEFAULT 0']]) {
      const columns=this.db.prepare('PRAGMA table_info(jobs)').all();
      if (!columns.some(column=>column.name===name)) this.db.exec(`ALTER TABLE jobs ADD COLUMN ${name} ${type}`);
    }
  }
  transaction(fn) { this.db.exec('BEGIN IMMEDIATE'); try { const result=fn(); this.db.exec('COMMIT'); return result; } catch(e) {this.db.exec('ROLLBACK'); throw e;} }
  published(id) { return this.db.prepare('SELECT * FROM published WHERE provider_id=?').get(id); }
  upsertPublished(p) { this.db.prepare('INSERT INTO published VALUES(?,?,?,?) ON CONFLICT(provider_id) DO UPDATE SET slug=excluded.slug,title=excluded.title,url=excluded.url').run(p.provider_id,p.slug,p.title,p.url); }
  request(provider, {requesterId=null, revision=false}={}) { return this.transaction(() => {
    const published=this.published(provider.id);
    const conflict=this.db.prepare("SELECT provider_id FROM published WHERE slug=? AND provider_id<>? UNION ALL SELECT provider_id FROM jobs WHERE slug=? AND provider_id<>? LIMIT 1").get(provider.slug,provider.id,provider.slug,provider.id);
    if (conflict) throw Error('Provider slug conflicts with an existing guide');
    if (published && !revision) return {status:'available', guide:published};
    let job=this.db.prepare("SELECT * FROM jobs WHERE provider_id=? AND state IN ('queued','researching','generating','reviewing','cleanup_pending','awaiting_review','approved','publishing','awaiting_merge')").get(provider.id);
    if (!job) {
      const last=this.db.prepare('SELECT * FROM jobs WHERE provider_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(provider.id);
      if (last?.state === 'failed') {
        if (last.pr_number) return {status:'retry_blocked', job:last, reason:'An existing pull request needs investigation before another attempt.'};
        // Pre-thread Codex runs cannot be safely recovered by the new cleanup protocol.
        if (/lease expired/i.test(last.error || '')) return {status:'retry_blocked', job:last, reason:'An older guide run stopped before browser closure could be confirmed.'};
      }
      {
        const now=Date.now(); const id=randomUUID();
        const kind=last?.state==='failed'?'retry':revision?'revision':'new';
        this.db.prepare('INSERT INTO jobs(id,provider_id,slug,name,kind,state,created_at,updated_at,progress,phase_updated_at,activity_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(id,provider.id,provider.slug,provider.name,kind,'queued',now,now,'Queued; waiting for the worker.',now,now);
        job=this.getJob(id);
      }
    }
    const requestId=randomUUID(); this.db.prepare('INSERT INTO requests VALUES(?,?,?,?,?)').run(requestId,provider.id,job.id,requesterId,Date.now());
    return {status:'requested', requestId, job};
  }); }
  getJob(id) { return this.db.prepare('SELECT * FROM jobs WHERE id=?').get(id); }
  providerJob(id) {
    return this.db.prepare("SELECT * FROM jobs WHERE provider_id=? ORDER BY CASE WHEN state IN ('queued','researching','generating','reviewing','cleanup_pending','approved','publishing','awaiting_merge') THEN 0 ELSE 1 END, created_at DESC, rowid DESC LIMIT 1").get(id);
  }
  claim(owner, leaseMs) { return this.transaction(() => {
    const now=Date.now();
    // A lease timeout is a cleanup handoff, never permission to start a second browser session.
    this.db.prepare("UPDATE jobs SET state='cleanup_pending',progress='The previous worker stopped responding. Reconnecting to its Codex session to close the browser safely.',phase_updated_at=?,updated_at=?,lease_owner=NULL,lease_until=NULL WHERE state IN ('researching','generating','reviewing','publishing') AND lease_until<?").run(now,now,now);
    const cleanup=this.db.prepare("SELECT * FROM jobs WHERE state='cleanup_pending' AND (lease_until IS NULL OR lease_until<?) ORDER BY created_at,rowid LIMIT 1").get(now);
    if (cleanup) {
      this.db.prepare("UPDATE jobs SET lease_owner=?,lease_until=?,updated_at=? WHERE id=? AND state='cleanup_pending' AND (lease_until IS NULL OR lease_until<?)").run(owner,now+leaseMs,now,cleanup.id,now);
      return this.getJob(cleanup.id);
    }
    if (this.db.prepare("SELECT id FROM jobs WHERE state='failed' AND error LIKE '%lease expired%' LIMIT 1").get()) return null;
    if (this.db.prepare("SELECT id FROM jobs WHERE state IN ('researching','generating','reviewing','publishing','cleanup_pending') LIMIT 1").get()) return null;
    const job=this.db.prepare("SELECT * FROM jobs WHERE state IN ('queued','approved') ORDER BY created_at, rowid LIMIT 1").get(); if (!job) return null;
    const next=job.state==='approved'?'publishing':'researching';
    this.db.prepare("UPDATE jobs SET state=?,progress=?,phase_updated_at=?,activity_at=?,lease_owner=?,lease_until=?,updated_at=?,attempts=attempts+1 WHERE id=?").run(next,next==='researching'?'Worker claimed the job; preparing the isolated Codex run.':'Worker claimed the validated candidate; preparing publication.',now,now,owner,now+leaseMs,now,job.id); return this.getJob(job.id);
  }); }
  heartbeat(id,owner,leaseMs) {const now=Date.now(); return this.db.prepare("UPDATE jobs SET lease_until=? WHERE id=? AND lease_owner=? AND lease_until>? AND state IN ('researching','generating','reviewing','publishing','cleanup_pending')").run(now+leaseMs,id,owner,now).changes===1;}
  renewExpiredLease(id, owner, expiredAt, leaseMs, expectedState) {
    const now=Date.now();
    // Only the still-owning worker can renew the exact expired lease after a confirmed macOS wake.
    return this.db.prepare(`
      UPDATE jobs SET lease_until=?
      WHERE id=? AND lease_owner=? AND lease_until=? AND lease_until<=?
      AND state=? AND state IN ('researching','generating','reviewing','publishing','cleanup_pending')
    `).run(now+leaseMs,id,owner,expiredAt,now,expectedState).changes===1;
  }
  update(id,owner, fields) { const allowed=['state','pr_number','pr_url','head_sha','validation','error','progress','execution','thread_id','active_turn_id','browser_closed_at','cleanup_turn_completed_at','checkpoint']; const keys=Object.keys(fields); if (!keys.length || keys.some(k=>!allowed.includes(k))) throw Error('Invalid job update'); const now=Date.now(); const addsActivity=keys.some(k=>['progress','thread_id','active_turn_id','browser_closed_at','cleanup_turn_completed_at'].includes(k)); const phaseChanged=keys.includes('state')||keys.includes('progress'); const sql=keys.map(k=>`${k}=?`); const values=keys.map(k=>k==='execution'&&fields[k]&&typeof fields[k]==='object'?JSON.stringify(fields[k]):fields[k]); if(phaseChanged){sql.push('phase_updated_at=?');values.push(now);} if(addsActivity){sql.push('activity_at=?');values.push(now);} const result=this.db.prepare(`UPDATE jobs SET ${sql.join(',')},updated_at=? WHERE id=? AND lease_owner=? AND lease_until>?`).run(...values,now,id,owner,now); if (!result.changes) throw Error('Job lease lost'); }
  beginCleanup(id,owner,leaseMs,progress='Closing the browser safely before allowing another guide job to start.') {const now=Date.now(); return this.db.prepare("UPDATE jobs SET state='cleanup_pending',progress=?,phase_updated_at=?,activity_at=?,updated_at=?,lease_until=? WHERE id=? AND lease_owner=? AND state IN ('researching','generating','reviewing','publishing','cleanup_pending')").run(progress,now,now,now,now+leaseMs,id,owner).changes===1;}
  completeCleanup(id,owner,error='The previous generation stopped before it finished. You can request this guide again.') {const now=Date.now(); return this.db.prepare("UPDATE jobs SET state='failed',error=COALESCE(error,?),progress='Browser cleanup completed. This guide can be requested again.',phase_updated_at=?,activity_at=?,updated_at=?,lease_owner=NULL,lease_until=NULL,active_turn_id=NULL WHERE id=? AND state='cleanup_pending' AND lease_owner=? AND lease_until>? AND browser_closed_at IS NOT NULL AND cleanup_turn_completed_at IS NOT NULL").run(error,now,now,now,id,owner,now).changes===1;}
  requeueCheckpoint(id, owner, checkpoint, limit) {
    const now=Date.now();
    return this.db.prepare(`
      UPDATE jobs SET state=?, checkpoint=?, recovery_count=recovery_count+1,
        progress='Browser cleanup completed. Resuming from saved guide work.',
        error=NULL, thread_id=NULL, active_turn_id=NULL, lease_owner=NULL, lease_until=NULL,
        phase_updated_at=?, activity_at=?, updated_at=?
      WHERE id=? AND lease_owner=? AND lease_until>? AND state='cleanup_pending'
        AND browser_closed_at IS NOT NULL AND cleanup_turn_completed_at IS NOT NULL AND recovery_count<?
    `).run(checkpoint==='validated'?'approved':'queued',checkpoint,now,now,now,id,owner,now,limit).changes===1;
  }
  releaseCleanupLease(id,owner,leaseMs) {const now=Date.now(); return this.db.prepare("UPDATE jobs SET lease_until=?,updated_at=? WHERE id=? AND state='cleanup_pending' AND lease_owner=?").run(now+leaseMs,now,id,owner).changes===1;}
  awaiting() {return this.db.prepare("SELECT * FROM jobs WHERE state='awaiting_merge'").all();}
  finish(id, state, error=null) {this.db.prepare("UPDATE jobs SET state=?,error=?,updated_at=?,lease_owner=NULL,lease_until=NULL WHERE id=? AND state='awaiting_merge'").run(state,error,Date.now(),id);}
}
