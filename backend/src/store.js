import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
export class Store {
  constructor(file) {
    if (file !== ':memory:') mkdirSync(path.dirname(file), {recursive:true});
    this.db = new DatabaseSync(file); this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, provider_id TEXT NOT NULL, slug TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, state TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, lease_owner TEXT, lease_until INTEGER, attempts INTEGER NOT NULL DEFAULT 0, pr_number INTEGER, pr_url TEXT, head_sha TEXT, validation TEXT, error TEXT);
      UPDATE jobs SET state='approved' WHERE state='awaiting_review';
      DROP INDEX IF EXISTS one_active_provider;
      CREATE UNIQUE INDEX one_active_provider ON jobs(provider_id) WHERE state IN ('queued','researching','generating','reviewing','awaiting_review','approved','publishing','awaiting_merge');
      CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY, provider_id TEXT NOT NULL, job_id TEXT REFERENCES jobs(id), requester_id TEXT, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS published (provider_id TEXT PRIMARY KEY, slug TEXT NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL);
    `);
  }
  transaction(fn) { this.db.exec('BEGIN IMMEDIATE'); try { const result=fn(); this.db.exec('COMMIT'); return result; } catch(e) {this.db.exec('ROLLBACK'); throw e;} }
  published(id) { return this.db.prepare('SELECT * FROM published WHERE provider_id=?').get(id); }
  upsertPublished(p) { this.db.prepare('INSERT INTO published VALUES(?,?,?,?) ON CONFLICT(provider_id) DO UPDATE SET slug=excluded.slug,title=excluded.title,url=excluded.url').run(p.provider_id,p.slug,p.title,p.url); }
  request(provider, {requesterId=null, retry=false, revision=false}={}) { return this.transaction(() => {
    const published=this.published(provider.id);
    const conflict=this.db.prepare("SELECT provider_id FROM published WHERE slug=? AND provider_id<>? UNION ALL SELECT provider_id FROM jobs WHERE slug=? AND provider_id<>? LIMIT 1").get(provider.slug,provider.id,provider.slug,provider.id);
    if (conflict) throw Error('Provider slug conflicts with an existing guide');
    if (published && !revision) return {status:'available', guide:published};
    let job=this.db.prepare("SELECT * FROM jobs WHERE provider_id=? AND state IN ('queued','researching','generating','reviewing','awaiting_review','approved','publishing','awaiting_merge')").get(provider.id);
    if (!job) {
      const last=this.db.prepare('SELECT * FROM jobs WHERE provider_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(provider.id);
      if (last?.state === 'failed' && !retry) return {status:'failed', job: last};
      if (retry && last?.state === 'failed') {
        if (last.pr_number) throw Error('Close and investigate the existing pull request before retrying');
        this.db.prepare("UPDATE jobs SET state='queued',error=NULL,updated_at=? WHERE id=?").run(Date.now(),last.id);
        job=this.getJob(last.id);
      } else {
        const now=Date.now(); const id=randomUUID();
        this.db.prepare('INSERT INTO jobs(id,provider_id,slug,name,kind,state,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)').run(id,provider.id,provider.slug,provider.name,revision?'revision':'new','queued',now,now);
        job=this.getJob(id);
      }
    }
    const requestId=randomUUID(); this.db.prepare('INSERT INTO requests VALUES(?,?,?,?,?)').run(requestId,provider.id,job.id,requesterId,Date.now());
    return {status:'requested', requestId, job};
  }); }
  getJob(id) { return this.db.prepare('SELECT * FROM jobs WHERE id=?').get(id); }
  claim(owner, leaseMs) { return this.transaction(() => {
    const now=Date.now();
    // An expired generator is not automatically restarted: its browser process may still be alive.
    this.db.prepare("UPDATE jobs SET state='failed',error='Worker lease expired; verify the browser and worker stopped before retrying',lease_owner=NULL,lease_until=NULL,updated_at=? WHERE state IN ('researching','generating','reviewing','publishing') AND lease_until<?").run(now,now);
    if (this.db.prepare("SELECT id FROM jobs WHERE state IN ('researching','generating','reviewing','publishing') OR (state='failed' AND error='Worker lease expired; verify the browser and worker stopped before retrying') LIMIT 1").get()) return null;
    const job=this.db.prepare("SELECT * FROM jobs WHERE state IN ('queued','approved') ORDER BY created_at, rowid LIMIT 1").get(); if (!job) return null;
    this.db.prepare("UPDATE jobs SET state=?,lease_owner=?,lease_until=?,updated_at=?,attempts=attempts+1 WHERE id=?").run(job.state==='approved'?'publishing':'researching',owner,now+leaseMs,now,job.id); return this.getJob(job.id);
  }); }
  heartbeat(id,owner,leaseMs) {const now=Date.now(); return this.db.prepare("UPDATE jobs SET lease_until=?,updated_at=? WHERE id=? AND lease_owner=? AND lease_until>? AND state IN ('researching','generating','reviewing','publishing')").run(now+leaseMs,now,id,owner,now).changes===1;}
  update(id,owner, fields) { const allowed=['state','pr_number','pr_url','head_sha','validation','error']; const keys=Object.keys(fields); if (!keys.length || keys.some(k=>!allowed.includes(k))) throw Error('Invalid job update'); const sql=keys.map(k=>`${k}=?`).join(','); const result=this.db.prepare(`UPDATE jobs SET ${sql},updated_at=? WHERE id=? AND lease_owner=? AND lease_until>?`).run(...keys.map(k=>fields[k]),Date.now(),id,owner,Date.now()); if (!result.changes) throw Error('Job lease lost'); }
  awaiting() {return this.db.prepare("SELECT * FROM jobs WHERE state='awaiting_merge'").all();}
  finish(id, state, error=null) {this.db.prepare("UPDATE jobs SET state=?,error=?,updated_at=?,lease_owner=NULL,lease_until=NULL WHERE id=? AND state='awaiting_merge'").run(state,error,Date.now(),id);}
}
