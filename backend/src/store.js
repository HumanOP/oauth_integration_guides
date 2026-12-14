import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
export const MAX_HOT_ATTEMPTS = 3;
export class Store {
  constructor(file) {
    if (file !== ':memory:') mkdirSync(path.dirname(file), {recursive:true});
    this.db = new DatabaseSync(file); this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, provider_id TEXT NOT NULL, slug TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, state TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, lease_owner TEXT, lease_until INTEGER, attempts INTEGER NOT NULL DEFAULT 0, pr_number INTEGER, pr_url TEXT, head_sha TEXT, validation TEXT, error TEXT, progress TEXT, execution TEXT, thread_id TEXT, active_turn_id TEXT, phase_updated_at INTEGER, activity_at INTEGER, browser_closed_at INTEGER, cleanup_turn_completed_at INTEGER);
      UPDATE jobs SET state='approved' WHERE state='awaiting_review';
      DROP INDEX IF EXISTS one_active_provider;
      CREATE UNIQUE INDEX one_active_provider ON jobs(provider_id) WHERE state IN ('queued','researching','generating','reviewing','cleanup_pending','awaiting_review','approved','publishing','awaiting_merge');
      CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY, provider_id TEXT NOT NULL, job_id TEXT REFERENCES jobs(id), requester_id TEXT, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS job_diagnostics (id INTEGER PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE, lane TEXT NOT NULL, event TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS job_diagnostics_job_lane ON job_diagnostics(job_id,lane,id);
      CREATE TABLE IF NOT EXISTS published (provider_id TEXT PRIMARY KEY, slug TEXT NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS dual_jobs (id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE, provider_id TEXT NOT NULL, slug TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, state TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, revision_of TEXT, error TEXT, progress TEXT);
      CREATE TABLE IF NOT EXISTS job_paths (parent_id TEXT NOT NULL REFERENCES dual_jobs(id) ON DELETE CASCADE, lane TEXT NOT NULL CHECK(lane IN ('hot','cold')), state TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, lease_owner TEXT, lease_until INTEGER, attempts INTEGER NOT NULL DEFAULT 0, validation TEXT, error TEXT, error_code TEXT, error_stage TEXT, progress TEXT, thread_id TEXT, active_turn_id TEXT, phase_updated_at INTEGER, activity_at INTEGER, browser_closed_at INTEGER, cleanup_turn_completed_at INTEGER, checkpoint TEXT, recovery_count INTEGER NOT NULL DEFAULT 0, candidate_id TEXT, PRIMARY KEY(parent_id,lane));
      CREATE TABLE IF NOT EXISTS candidates (id TEXT PRIMARY KEY, parent_id TEXT NOT NULL REFERENCES dual_jobs(id) ON DELETE CASCADE, lane TEXT NOT NULL CHECK(lane IN ('hot','cold')), state TEXT NOT NULL, path TEXT, edition TEXT, version TEXT, sha256 TEXT, predecessor_sha TEXT, merged_base_sha TEXT, base_sha TEXT, head_sha TEXT, pr_number INTEGER, pr_url TEXT, branch TEXT, file_manifest TEXT, metadata TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS candidates_parent_lane ON candidates(parent_id,lane,created_at DESC);
      CREATE TABLE IF NOT EXISTS dual_publications (parent_id TEXT PRIMARY KEY REFERENCES dual_jobs(id) ON DELETE CASCADE, state TEXT NOT NULL DEFAULT 'idle', lane TEXT, lease_owner TEXT, lease_until INTEGER, pr_number INTEGER, pr_url TEXT, head_sha TEXT, predecessor_sha TEXT, merged_base_sha TEXT, base_sha TEXT, branch TEXT, edition TEXT, version TEXT, file_manifest TEXT, error TEXT, result TEXT, phase_updated_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      DROP INDEX IF EXISTS one_active_dual_provider;
      CREATE UNIQUE INDEX one_active_dual_provider ON dual_jobs(provider_id) WHERE state IN ('queued','researching','generating','reviewing','cleanup_pending','candidate_ready','awaiting_publication','publishing','awaiting_remote','awaiting_merge','awaiting_deploy');
    `);
    for (const [name, type] of [['progress','TEXT'],['execution','TEXT'],['thread_id','TEXT'],['active_turn_id','TEXT'],['phase_updated_at','INTEGER'],['activity_at','INTEGER'],['browser_closed_at','INTEGER'],['cleanup_turn_completed_at','INTEGER'],['checkpoint','TEXT'],['recovery_count','INTEGER NOT NULL DEFAULT 0']]) {
      const columns=this.db.prepare('PRAGMA table_info(jobs)').all();
      if (!columns.some(column=>column.name===name)) this.db.exec(`ALTER TABLE jobs ADD COLUMN ${name} ${type}`);
    }
    for (const [name, type] of [['job_id','TEXT'],['edition','TEXT'],['version','TEXT']]) {
      const columns=this.db.prepare('PRAGMA table_info(published)').all();
      if (!columns.some(column=>column.name===name)) this.db.exec(`ALTER TABLE published ADD COLUMN ${name} ${type}`);
    }
    for (const table of ['candidates','dual_publications']) {
      const columns=this.db.prepare(`PRAGMA table_info(${table})`).all();
      for (const [name,type] of [['predecessor_sha','TEXT'],['merged_base_sha','TEXT'],...(table==='dual_publications'?[['phase_updated_at','INTEGER']]:[])]) if (!columns.some(column=>column.name===name)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
    }
    const pathColumns=this.db.prepare('PRAGMA table_info(job_paths)').all();
    for (const [name,type] of [['validation','TEXT'],['error_code','TEXT'],['error_stage','TEXT']]) if(!pathColumns.some(column=>column.name===name))this.db.exec(`ALTER TABLE job_paths ADD COLUMN ${name} ${type}`);
  }
  transaction(fn) { this.db.exec('BEGIN IMMEDIATE'); try { const result=fn(); this.db.exec('COMMIT'); return result; } catch(e) {this.db.exec('ROLLBACK'); throw e;} }
  appendJobDiagnostic(jobId,lane,event) {
    return this.transaction(()=>{
      this.db.prepare('INSERT INTO job_diagnostics(job_id,lane,event) VALUES(?,?,?)').run(jobId,lane,JSON.stringify(event));
      this.db.prepare(`DELETE FROM job_diagnostics WHERE job_id=? AND lane=? AND id IN (
        SELECT id FROM job_diagnostics WHERE job_id=? AND lane=? ORDER BY id DESC LIMIT -1 OFFSET 80
      )`).run(jobId,lane,jobId,lane);
    });
  }
  published(id) { return this.db.prepare('SELECT * FROM published WHERE provider_id=?').get(id); }
  upsertPublished(p) { this.db.prepare('INSERT INTO published(provider_id,slug,title,url,job_id,edition,version) VALUES(?,?,?,?,?,?,?) ON CONFLICT(provider_id) DO UPDATE SET slug=excluded.slug,title=excluded.title,url=excluded.url,job_id=COALESCE(excluded.job_id,published.job_id),edition=COALESCE(excluded.edition,published.edition),version=COALESCE(excluded.version,published.version) WHERE published.job_id IS NULL OR excluded.job_id IS NOT NULL').run(p.provider_id,p.slug,p.title,p.url,p.job_id??null,p.edition??null,p.version??null); }
  seedPublished(p) { return this.db.prepare('INSERT OR IGNORE INTO published(provider_id,slug,title,url,job_id,edition,version) VALUES(?,?,?,?,?,?,?)').run(p.provider_id,p.slug,p.title,p.url,p.job_id??null,p.edition??null,p.version??null).changes===1; }
  request(provider, options={}) {
    if (options.dual === true) return this.requestDual(provider, options);
    const {requesterId=null, revision=false}=options;
    return this.transaction(() => {
    const published=this.published(provider.id);
    const conflict=this.db.prepare("SELECT provider_id FROM published WHERE slug=? AND provider_id<>? UNION ALL SELECT provider_id FROM jobs WHERE slug=? AND provider_id<>? LIMIT 1").get(provider.slug,provider.id,provider.slug,provider.id);
    if (conflict) throw Error('Provider slug conflicts with an existing guide');
    const dualActive=this.db.prepare(`SELECT d.* FROM dual_jobs d JOIN dual_publications p ON p.parent_id=d.id
      WHERE d.provider_id=? AND d.state IN ('queued','researching','generating','reviewing','cleanup_pending','candidate_ready','awaiting_publication','publishing','awaiting_remote','awaiting_merge','awaiting_deploy')
      ORDER BY d.created_at DESC LIMIT 1`).get(provider.id);
    if (dualActive) {
      const requestId=randomUUID(); this.db.prepare('INSERT INTO requests VALUES(?,?,?,?,?)').run(requestId,provider.id,dualActive.id,requesterId,Date.now());
      return {status:'requested',requestId,job:this.getJob(dualActive.id),parent:this.getDualJob(dualActive.id)};
    }
    const blockedDual=this.db.prepare(`SELECT d.id,j.* FROM dual_jobs d JOIN jobs j ON j.id=d.id JOIN dual_publications p ON p.parent_id=d.id WHERE d.provider_id=? AND p.state IN ('awaiting_remote','blocked') ORDER BY d.created_at DESC LIMIT 1`).get(provider.id);
    if (blockedDual) return {status:'retry_blocked',job:blockedDual,reason:'A previous publication has an unresolved remote outcome and needs reconciliation before another attempt.'};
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
  requestDual(provider, {requesterId=null, revision=false}={}) { return this.transaction(() => {
    const live=this.published(provider.id);
    // The published route is authoritative for a revision. Catalog slugs can
    // change while an already-published route remains stable.
    const requestedProvider=live&&revision?{...provider,slug:live.slug}:provider;
    const conflict=this.db.prepare(`
      SELECT provider_id FROM published WHERE slug=? AND provider_id<>?
      UNION ALL SELECT provider_id FROM jobs WHERE slug=? AND provider_id<>?
      UNION ALL SELECT provider_id FROM dual_jobs WHERE slug=? AND provider_id<>? LIMIT 1
    `).get(requestedProvider.slug,provider.id,requestedProvider.slug,provider.id,requestedProvider.slug,provider.id);
    if (conflict) throw Error('Provider slug conflicts with an existing guide');
    let parent=this.db.prepare(`SELECT * FROM dual_jobs WHERE provider_id=? AND state IN ('queued','researching','generating','reviewing','cleanup_pending','candidate_ready','awaiting_publication','publishing','awaiting_remote','awaiting_merge','awaiting_deploy') ORDER BY created_at DESC,rowid DESC LIMIT 1`).get(provider.id);
    if(parent&&revision&&live?.job_id===parent.id&&this.db.prepare('SELECT state FROM dual_publications WHERE parent_id=?').get(parent.id)?.state==='confirmed') {
      const running=this.db.prepare("SELECT lane FROM job_paths WHERE parent_id=? AND state IN ('researching','generating','reviewing','cleanup_pending','publishing') LIMIT 1").get(parent.id);
      if(!running) {this.supersedeDualTail(parent.id);parent=null;}
    }
    let job;
    if (parent) {
      job=this.getJob(parent.id);
    } else {
    const legacyActive=this.db.prepare(`SELECT * FROM jobs WHERE provider_id=? AND id NOT IN (SELECT id FROM dual_jobs) AND state IN ('queued','researching','generating','reviewing','cleanup_pending','awaiting_review','approved','publishing','awaiting_merge') ORDER BY created_at DESC,rowid DESC LIMIT 1`).get(provider.id);
      // Let an in-flight pre-dual run finish under its original worker, thread,
      // and workspace. Requests coalesce onto it; the next fresh job can be dual.
      if (legacyActive) {
        const requestId=randomUUID();
        this.db.prepare('INSERT INTO requests VALUES(?,?,?,?,?)').run(requestId,provider.id,legacyActive.id,requesterId,Date.now());
        return {status:'requested',requestId,job:legacyActive,legacy:true,parent:null};
      }
      if (live && !revision) return {status:'available',guide:live};
      const unresolved=this.db.prepare(`
        SELECT d.id,j.* FROM dual_jobs d JOIN jobs j ON j.id=d.id
        JOIN dual_publications p ON p.parent_id=d.id
        WHERE d.provider_id=? AND p.state IN ('awaiting_remote','blocked')
        ORDER BY d.created_at DESC LIMIT 1
      `).get(provider.id);
      if (unresolved) return {status:'retry_blocked',job:unresolved,reason:'A previous publication has an unresolved remote outcome and needs reconciliation before another attempt.'};
      const last=this.db.prepare('SELECT * FROM jobs WHERE provider_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1').get(provider.id);
      if (last?.state==='failed') {
        if (last.pr_number) return {status:'retry_blocked',job:last,reason:'An existing pull request needs investigation before another attempt.'};
        if (/lease expired/i.test(last.error||'')) return {status:'retry_blocked',job:last,reason:'An older guide run stopped before browser closure could be confirmed.'};
      }
      const now=Date.now();
      const id=randomUUID();
      const kind=revision?'revision':last?.state==='failed'?'retry':'new';
      this.db.prepare(`INSERT INTO jobs(id,provider_id,slug,name,kind,state,created_at,updated_at,progress,phase_updated_at,activity_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(id,provider.id,requestedProvider.slug,requestedProvider.name,kind,'queued',now,now,'Queued; waiting for the worker.',now,now);
      job=this.getJob(id);
      this.db.prepare(`INSERT INTO dual_jobs(id,provider_id,slug,name,kind,state,created_at,updated_at,revision_of,error,progress)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(id,provider.id,requestedProvider.slug,requestedProvider.name,kind,'queued',now,now,revision?live?.job_id??null:null,null,'Queued; waiting for the worker.');
      this.db.prepare(`INSERT INTO job_paths(parent_id,lane,state,created_at,updated_at,lease_owner,lease_until,attempts,error,progress,thread_id,active_turn_id,phase_updated_at,activity_at,browser_closed_at,cleanup_turn_completed_at,checkpoint,recovery_count)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,'cold','queued',now,now,null,null,0,null,'Queued; waiting for the worker.',null,null,now,now,null,null,null,0);
      this.db.prepare(`INSERT INTO job_paths(parent_id,lane,state,created_at,updated_at,progress,phase_updated_at,activity_at) VALUES(?,?,?,?,?,?,?,?)`).run(id,'hot','queued',now,now,'Queued; waiting for the worker.',now,now);
      this.db.prepare(`INSERT INTO dual_publications(parent_id,state,created_at,updated_at) VALUES(?,'idle',?,?)`).run(id,now,now);
      parent=this.db.prepare('SELECT * FROM dual_jobs WHERE id=?').get(id);
      job=this.getJob(id);
    }
    const requestId=randomUUID();
    this.db.prepare('INSERT INTO requests VALUES(?,?,?,?,?)').run(requestId,provider.id,parent.id,requesterId,Date.now());
    return {status:'requested',requestId,job,parent:this.getDualJob(parent.id)};
  }); }
  getJob(id) { return this.db.prepare('SELECT * FROM jobs WHERE id=?').get(id); }
  getDualJob(id) {
    const parent=this.db.prepare('SELECT * FROM dual_jobs WHERE id=?').get(id);
    if (!parent) return null;
    const paths=this.db.prepare('SELECT * FROM job_paths WHERE parent_id=?').all(id);
    const candidates=this.db.prepare(`SELECT * FROM candidates WHERE parent_id=? ORDER BY created_at DESC`).all(id);
    const publication=this.db.prepare('SELECT * FROM dual_publications WHERE parent_id=?').get(id)??null;
    return {...parent,paths:Object.fromEntries(paths.map(row=>[row.lane,row])),candidates:Object.fromEntries(['hot','cold'].map(lane=>[lane,candidates.find(row=>row.lane===lane)??null])),publication};
  }
  dualProviderJob(providerId) {
    const parent=this.db.prepare(`SELECT id FROM dual_jobs WHERE provider_id=? ORDER BY CASE WHEN state IN ('queued','researching','generating','reviewing','cleanup_pending','candidate_ready','awaiting_publication','publishing','awaiting_remote','awaiting_merge','awaiting_deploy') THEN 0 ELSE 1 END,created_at DESC LIMIT 1`).get(providerId);
    return parent?this.getDualJob(parent.id):null;
  }
  liveGuide(providerId) { return this.published(providerId); }
  aggregateGuide(providerId) { return {provider_id:providerId,live:this.liveGuide(providerId),job:this.dualProviderJob(providerId)}; }
  latestDualParent(providerId) { return this.db.prepare('SELECT id FROM dual_jobs WHERE provider_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1').get(providerId)?.id??null; }
  latestProviderJob(providerId) { return this.db.prepare('SELECT id FROM jobs WHERE provider_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1').get(providerId)?.id??null; }
  supersedeDualTail(parentId) {
    const now=Date.now();
    const cold=this.db.prepare("SELECT state FROM job_paths WHERE parent_id=? AND lane='cold'").get(parentId);
    this.db.prepare("UPDATE candidates SET state='superseded',updated_at=? WHERE parent_id=? AND state='candidate_ready'").run(now,parentId);
    this.db.prepare("UPDATE job_paths SET state='skipped',progress='Superseded by an explicit newer revision.',lease_owner=NULL,lease_until=NULL,updated_at=? WHERE parent_id=? AND state IN ('queued','approved','candidate_ready')").run(now,parentId);
    if(cold&&['queued','approved','candidate_ready'].includes(cold.state))this.updateColdProjection(parentId,{state:'skipped',progress:'Superseded by an explicit newer revision.',lease_owner:null,lease_until:null},now,'cold');
    this.syncDualParent(parentId,now);
  }
  pathJob(parentId,lane) {
    const parent=this.db.prepare('SELECT * FROM dual_jobs WHERE id=?').get(parentId);
    const pathRow=this.db.prepare('SELECT * FROM job_paths WHERE parent_id=? AND lane=?').get(parentId,lane);
    if (!parent||!pathRow) return null;
    const legacy=this.getJob(parentId)??{};
    return {...legacy,...parent,...pathRow,id:parentId,parent_id:parentId,lane,provider_id:parent.provider_id,slug:parent.slug,name:parent.name,kind:parent.kind};
  }
  syncDualParent(parentId, now=Date.now()) {
    const paths=this.db.prepare('SELECT lane,state,progress,error FROM job_paths WHERE parent_id=?').all(parentId);
    const pub=this.db.prepare('SELECT state,edition FROM dual_publications WHERE parent_id=?').get(parentId);
    const coldCandidate=this.db.prepare("SELECT edition,state FROM candidates WHERE parent_id=? AND lane='cold' ORDER BY created_at DESC LIMIT 1").get(parentId);
    const live=this.db.prepare('SELECT l.job_id,l.edition FROM published l JOIN dual_jobs d ON d.provider_id=l.provider_id WHERE d.id=?').get(parentId);
    const ready=paths.some(p=>p.state==='candidate_ready');
    if (!paths.length) return;
    const active=new Set(['queued','researching','generating','reviewing','cleanup_pending','publishing']);
    let state;
    if (paths.some(p=>p.state==='cleanup_pending')) state='cleanup_pending';
    else if (paths.some(p=>['generating','reviewing','researching'].includes(p.state))) state=paths.find(p=>['generating','reviewing','researching'].includes(p.state)).state;
    else if (paths.some(p=>p.state==='queued')) state='queued';
    else if (pub?.state==='publishing') state='publishing';
    else if (pub?.state==='awaiting_remote') state='awaiting_remote';
    else if (pub?.state==='awaiting_merge') state='awaiting_merge';
    else if (pub?.state==='merged'||pub?.state==='awaiting_deploy') state='awaiting_deploy';
    else if (pub?.state==='blocked') state='blocked';
    else if (pub?.state==='failed') state=ready?'awaiting_publication':'failed';
    else if (pub?.state==='confirmed') state=pub?.edition==='text'&&live?.job_id===parentId&&coldCandidate?.edition==='screenshots'&&coldCandidate?.state==='candidate_ready'?'awaiting_publication':paths.some(p=>active.has(p.state))?'queued':'published';
    else if (ready) state='awaiting_publication';
    else if (paths.every(p=>p.state==='failed'||p.state==='skipped')) state='failed';
    else if (paths.every(p=>p.state==='candidate_ready'||p.state==='complete'||p.state==='skipped')) state='awaiting_publication';
    else state='awaiting_publication';
    const progress=paths.find(p=>active.has(p.state))?.progress??`Hot: ${paths.find(p=>p.lane==='hot')?.state??'missing'}; cold: ${paths.find(p=>p.lane==='cold')?.state??'missing'}.`;
    const error=paths.find(p=>p.error)?.error??null;
    this.db.prepare('UPDATE dual_jobs SET state=?,updated_at=?,error=?,progress=? WHERE id=?').run(state,now,error,progress,parentId);
  }
  updateColdProjection(parentId, fields, now=Date.now(), lane='cold') {
    if (lane!=='cold') return;
    const pathRow=this.db.prepare("SELECT * FROM job_paths WHERE parent_id=? AND lane='cold'").get(parentId);
    if (!pathRow) return;
    const legacyAllowed=['state','validation','error','progress','thread_id','active_turn_id','phase_updated_at','activity_at','browser_closed_at','cleanup_turn_completed_at','checkpoint','recovery_count','lease_owner','lease_until','attempts'];
    const updates={...fields};
    const keys=Object.keys(updates).filter(key=>legacyAllowed.includes(key));
    if (!keys.length) return;
    const values=keys.map(k=>updates[k]);
    this.db.prepare(`UPDATE jobs SET ${keys.map(k=>`${k}=?`).join(',')},updated_at=? WHERE id=?`).run(...values,now,parentId);
  }
  claimPath(owner, leaseMs, lane=null, maxActive=1) { return this.transaction(() => {
    if (lane!==null&&!['hot','cold'].includes(lane)) throw Error('Invalid job lane');
    const now=Date.now();
    const activeStates=['researching','generating','reviewing','publishing','cleanup_pending'];
    const activeSql=activeStates.map(s=>`'${s}'`).join(',');
    // Lease expiry starts the same safe cleanup handoff used by legacy jobs.
    const expired=this.db.prepare(`SELECT parent_id,lane FROM job_paths WHERE state IN ('researching','generating','reviewing','publishing') AND lease_until<?`).all(now);
    this.db.prepare(`UPDATE job_paths SET state='cleanup_pending',progress='The previous worker stopped responding. Reconnecting to its Codex session to close the browser safely.',phase_updated_at=?,updated_at=?,lease_owner=NULL,lease_until=NULL WHERE lane='cold' AND state IN ('researching','generating','reviewing','publishing') AND lease_until<?`).run(now,now,now);
    this.db.prepare(`UPDATE job_paths SET state=CASE WHEN attempts>=? THEN 'failed' ELSE 'queued' END,
      error=CASE WHEN attempts>=? THEN COALESCE(error,'Hot lane retry limit reached after repeated lease loss.') ELSE error END,
      error_code=CASE WHEN attempts>=? THEN COALESCE(error_code,'HOT_LEASE_EXPIRED') ELSE NULL END,
      error_stage=CASE WHEN attempts>=? THEN COALESCE(error_stage,'worker') ELSE NULL END,
      progress=CASE WHEN attempts>=? THEN 'Hot lane stopped after repeated worker lease loss.' ELSE 'The hot worker stopped responding. Resuming this lane from its saved workspace.' END,
      thread_id=NULL,active_turn_id=NULL,phase_updated_at=?,updated_at=?,lease_owner=NULL,lease_until=NULL
      WHERE lane='hot' AND state IN ('researching','generating','reviewing','publishing') AND lease_until<?`).run(MAX_HOT_ATTEMPTS,MAX_HOT_ATTEMPTS,MAX_HOT_ATTEMPTS,MAX_HOT_ATTEMPTS,MAX_HOT_ATTEMPTS,now,now,now);
    this.db.prepare("UPDATE job_paths SET state='queued',progress='The hot worker stopped responding. Resuming this lane from its saved workspace.',phase_updated_at=?,updated_at=?,lease_owner=NULL,lease_until=NULL,thread_id=NULL,active_turn_id=NULL WHERE lane='hot' AND state='cleanup_pending' AND (lease_until IS NULL OR lease_until<?)").run(now,now,now);
    for (const row of expired) {
      this.updateColdProjection(row.parent_id,{state:row.lane==='cold'?'cleanup_pending':'queued',progress:row.lane==='cold'?'The previous worker stopped responding. Reconnecting to its Codex session to close the browser safely.':'The hot worker stopped responding. Resuming this lane from its saved workspace.',phase_updated_at:now,updated_at:now,lease_owner:null,lease_until:null},now,row.lane);
      this.syncDualParent(row.parent_id,now);
    }
    // Cold paths share the single browser slot with every non-dual legacy job.
    if (lane==='cold' && this.db.prepare("SELECT id FROM jobs WHERE id NOT IN (SELECT id FROM dual_jobs) AND state='failed' AND error LIKE '%lease expired%' LIMIT 1").get()) return null;
    if (lane==='cold' && this.db.prepare(`SELECT id FROM jobs WHERE id NOT IN (SELECT id FROM dual_jobs) AND state IN (${activeSql}) LIMIT 1`).get()) return null;
    if (lane==='cold' && this.db.prepare(`SELECT parent_id FROM job_paths WHERE lane='cold' AND state IN (${activeSql}) AND lease_until>? LIMIT 1`).get(now)) return null;
    if (lane==='hot') {
      const limit=Number.isInteger(maxActive)&&maxActive>0?maxActive:1;
      if (this.db.prepare(`SELECT COUNT(*) AS count FROM job_paths WHERE lane='hot' AND state IN (${activeSql}) AND lease_until>?`).get(now).count>=limit) return null;
    }
    const cleanup=this.db.prepare(`SELECT parent_id,lane FROM job_paths WHERE lane='cold' AND state='cleanup_pending' AND (lease_until IS NULL OR lease_until<?) ${lane?`AND lane='${lane}'`:''} ORDER BY created_at,rowid LIMIT 1`).get(now);
    if (cleanup) {
      if (cleanup.lane==='cold' && this.db.prepare(`SELECT id FROM jobs WHERE id NOT IN (SELECT id FROM dual_jobs) AND state IN (${activeSql}) LIMIT 1`).get()) return null;
      const changed=this.db.prepare(`UPDATE job_paths SET lease_owner=?,lease_until=?,updated_at=? WHERE parent_id=? AND lane=? AND state='cleanup_pending' AND (lease_until IS NULL OR lease_until<?)`).run(owner,now+leaseMs,now,cleanup.parent_id,cleanup.lane,now).changes===1;
      if (!changed) return null;
      if (cleanup.lane==='cold') this.updateColdProjection(cleanup.parent_id,{lease_owner:owner,lease_until:now+leaseMs},now,cleanup.lane);
      this.syncDualParent(cleanup.parent_id,now);
      return this.pathJob(cleanup.parent_id,cleanup.lane);
    }
    // Old jobs keep using Store.claim. Do not let either scheduler overlap a
    // same-provider legacy run or an already leased sibling path.
    const options=lane?[lane]:['cold','hot'];
    for (const nextLane of options) {
      if (nextLane==='cold') {
        if (this.db.prepare(`SELECT id FROM jobs WHERE id NOT IN (SELECT id FROM dual_jobs) AND state IN (${activeSql}) LIMIT 1`).get()) continue;
        if (this.db.prepare(`SELECT parent_id FROM job_paths WHERE lane='cold' AND state IN (${activeSql}) AND lease_until>? LIMIT 1`).get(now)) continue;
      } else {
        const limit=Number.isInteger(maxActive)&&maxActive>0?maxActive:1;
        if (this.db.prepare(`SELECT COUNT(*) AS count FROM job_paths WHERE lane='hot' AND state IN (${activeSql}) AND lease_until>?`).get(now).count>=limit) continue;
      }
      const pathRow=this.db.prepare(`SELECT p.*,d.provider_id,d.slug,d.name,d.kind FROM job_paths p JOIN dual_jobs d ON d.id=p.parent_id
        WHERE p.lane=? AND p.state IN ('queued','approved')
          AND NOT EXISTS(SELECT 1 FROM job_paths q JOIN dual_jobs dq ON dq.id=q.parent_id WHERE q.parent_id<>p.parent_id AND dq.provider_id=d.provider_id AND q.state IN (${activeSql}) AND q.lease_until>?)
          AND NOT EXISTS(SELECT 1 FROM jobs j WHERE j.provider_id=d.provider_id AND j.id NOT IN (SELECT id FROM dual_jobs) AND j.state IN (${activeSql}))
        ORDER BY p.created_at,d.created_at,p.parent_id LIMIT 1`).get(nextLane,now);
      if (!pathRow) continue;
      const nextState=pathRow.state==='approved'?'publishing':'researching';
      const changed=this.db.prepare(`UPDATE job_paths SET state=?,progress=?,phase_updated_at=?,activity_at=?,lease_owner=?,lease_until=?,updated_at=?,attempts=attempts+1 WHERE parent_id=? AND lane=? AND state IN ('queued','approved')`).run(nextState,`Worker claimed the ${nextLane} lane; preparing the isolated run.`,now,now,owner,now+leaseMs,now,pathRow.parent_id,nextLane).changes===1;
      if (!changed) continue;
      if (nextLane==='cold') this.updateColdProjection(pathRow.parent_id,{state:nextState,progress:'Worker claimed the cold lane; preparing the isolated run.',phase_updated_at:now,activity_at:now,lease_owner:owner,lease_until:now+leaseMs,attempts:pathRow.attempts+1},now,nextLane);
      this.syncDualParent(pathRow.parent_id,now);
      return this.pathJob(pathRow.parent_id,nextLane);
    }
    return null;
  }); }
  heartbeatPath(parentId,lane,owner,leaseMs) { return this.transaction(() => {
    const now=Date.now(); const result=this.db.prepare(`UPDATE job_paths SET lease_until=?,updated_at=? WHERE parent_id=? AND lane=? AND lease_owner=? AND lease_until>? AND state IN ('researching','generating','reviewing','publishing','cleanup_pending')`).run(now+leaseMs,now,parentId,lane,owner,now);
    if (result.changes!==1) return false;
    if (lane==='cold') this.updateColdProjection(parentId,{lease_until:now+leaseMs},now,lane);
    return true;
  }); }
  renewExpiredPathLease(parentId,lane,owner,expiredAt,leaseMs,expectedState) { return this.transaction(() => {
    const now=Date.now();const changed=this.db.prepare(`UPDATE job_paths SET lease_until=?,updated_at=? WHERE parent_id=? AND lane=? AND lease_owner=? AND lease_until=? AND lease_until<=? AND state=? AND state IN ('researching','generating','reviewing','publishing','cleanup_pending')`).run(now+leaseMs,now,parentId,lane,owner,expiredAt,now,expectedState).changes===1;
    if(changed&&lane==='cold')this.updateColdProjection(parentId,{lease_until:now+leaseMs},now,lane);
    return changed;
  }); }
  updatePath(parentId,lane,owner,fields) { return this.transaction(() => {
    const allowed=['state','validation','error','error_code','error_stage','progress','thread_id','active_turn_id','browser_closed_at','cleanup_turn_completed_at','checkpoint','recovery_count'];
    const inputKeys=Object.keys(fields); if (!inputKeys.length||inputKeys.some(k=>!allowed.includes(k))) throw Error('Invalid path update');
    const now=Date.now();
    const current=this.db.prepare('SELECT attempts FROM job_paths WHERE parent_id=? AND lane=? AND lease_owner=? AND lease_until>?').get(parentId,lane,owner,now);
    if(!current)throw Error('Job path lease lost');
    const changes={...fields};
    if(lane==='hot'&&fields.state==='queued'&&current.attempts>=MAX_HOT_ATTEMPTS) {
      changes.state='failed';changes.error=fields.error??'Hot lane retry limit reached after repeated interrupted turns.';
      changes.error_code=fields.error_code??'HOT_RETRY_LIMIT';changes.error_stage=fields.error_stage??'worker';
      changes.progress='Hot lane stopped after repeated interrupted turns.';
    }
    const keys=Object.keys(changes);
    const addsActivity=keys.some(k=>['progress','thread_id','active_turn_id','browser_closed_at','cleanup_turn_completed_at'].includes(k));
    const phaseChanged=keys.includes('state')||keys.includes('progress'); const sql=keys.map(k=>`${k}=?`); const values=keys.map(k=>changes[k]);
    if (phaseChanged) {sql.push('phase_updated_at=?');values.push(now);} if (addsActivity) {sql.push('activity_at=?');values.push(now);}
    if (changes.state&&['queued','candidate_ready','failed','complete','skipped'].includes(changes.state)) {
      sql.push('lease_owner=NULL','lease_until=NULL');
      if(changes.state==='queued')sql.push('thread_id=NULL','active_turn_id=NULL','error_code=NULL','error_stage=NULL');
    }
    const changed=this.db.prepare(`UPDATE job_paths SET ${sql.join(',')},updated_at=? WHERE parent_id=? AND lane=? AND lease_owner=? AND lease_until>?`).run(...values,now,parentId,lane,owner,now);
    if (!changed.changes) throw Error('Job path lease lost');
    this.updateColdProjection(parentId,{...changes,...(changes.state&&['queued','candidate_ready','failed','complete','skipped'].includes(changes.state)?{lease_owner:null,lease_until:null}:{}),...(changes.state==='queued'?{thread_id:null,active_turn_id:null,error_code:null,error_stage:null}:{}),...(phaseChanged?{phase_updated_at:now}:{}),...(addsActivity?{activity_at:now}:{})},now,lane);
    this.syncDualParent(parentId,now);
  }); }
  beginPathCleanup(parentId,lane,owner,leaseMs,progress='Closing the browser safely before allowing another guide job to start.') { return this.transaction(() => {
    if(lane!=='cold')return false;
    const now=Date.now(); const changed=this.db.prepare(`UPDATE job_paths SET state='cleanup_pending',progress=?,phase_updated_at=?,activity_at=?,updated_at=?,lease_until=? WHERE parent_id=? AND lane=? AND lease_owner=? AND state IN ('researching','generating','reviewing','publishing','cleanup_pending')`).run(progress,now,now,now,now+leaseMs,parentId,lane,owner).changes===1;
    if (changed) {this.updateColdProjection(parentId,{state:'cleanup_pending',progress,phase_updated_at:now,activity_at:now,lease_until:now+leaseMs},now,lane);this.syncDualParent(parentId,now);} return changed;
  }); }
  completePathCleanup(parentId,lane,owner,error='The previous generation stopped before it finished. You can request this guide again.') { return this.transaction(() => {
    if(lane!=='cold')return false;
    const now=Date.now(); const changed=this.db.prepare(`UPDATE job_paths SET state='failed',error=COALESCE(error,?),progress='Browser cleanup completed. This guide can be requested again.',phase_updated_at=?,activity_at=?,updated_at=?,lease_owner=NULL,lease_until=NULL,active_turn_id=NULL WHERE parent_id=? AND lane=? AND state='cleanup_pending' AND lease_owner=? AND lease_until>? AND browser_closed_at IS NOT NULL AND cleanup_turn_completed_at IS NOT NULL`).run(error,now,now,now,parentId,lane,owner,now).changes===1;
    if (changed) {this.updateColdProjection(parentId,{state:'failed',error,progress:'Browser cleanup completed. This guide can be requested again.',phase_updated_at:now,activity_at:now,lease_owner:null,lease_until:null,active_turn_id:null},now,lane);this.syncDualParent(parentId,now);} return changed;
  }); }
  requeuePathCheckpoint(parentId,lane,owner,checkpoint,limit) { return this.transaction(() => {
    if(lane!=='cold')return false;
    const now=Date.now(); const next=checkpoint==='validated'?'approved':'queued';
    const changed=this.db.prepare(`UPDATE job_paths SET state=?,checkpoint=?,recovery_count=recovery_count+1,progress='Browser cleanup completed. Resuming from saved guide work.',error=NULL,error_code=NULL,error_stage=NULL,thread_id=NULL,active_turn_id=NULL,lease_owner=NULL,lease_until=NULL,phase_updated_at=?,activity_at=?,updated_at=? WHERE parent_id=? AND lane=? AND lease_owner=? AND lease_until>? AND state='cleanup_pending' AND browser_closed_at IS NOT NULL AND cleanup_turn_completed_at IS NOT NULL AND recovery_count<?`).run(next,checkpoint,now,now,now,parentId,lane,owner,now,limit).changes===1;
    if (changed) {this.updateColdProjection(parentId,{state:next,checkpoint,progress:'Browser cleanup completed. Resuming from saved guide work.',error:null,thread_id:null,active_turn_id:null,lease_owner:null,lease_until:null,phase_updated_at:now,activity_at:now,recovery_count:1},now,lane);this.syncDualParent(parentId,now);} return changed;
  }); }
  releasePathCleanupLease(parentId,lane,owner,leaseMs) { return this.transaction(() => {
    const now=Date.now();const changed=this.db.prepare("UPDATE job_paths SET lease_until=?,updated_at=? WHERE parent_id=? AND lane=? AND state='cleanup_pending' AND lease_owner=?").run(now+leaseMs,now,parentId,lane,owner).changes===1;
    if (changed&&lane==='cold') this.updateColdProjection(parentId,{lease_until:now+leaseMs},now,lane);return changed;
  }); }
  recordCandidate(parentId,lane,owner,candidate={}) { return this.transaction(() => {
    const now=Date.now(); const pathRow=this.db.prepare('SELECT * FROM job_paths WHERE parent_id=? AND lane=? AND lease_owner=? AND lease_until>?').get(parentId,lane,owner,now);
    if (!pathRow) throw Error('Job path lease lost');
    if (!['hot','cold'].includes(lane) || (lane==='hot' && candidate.edition!=='text') || (lane==='cold' && !['text','screenshots'].includes(candidate.edition))) {
      throw Object.assign(new Error('Candidate lane and edition are inconsistent.'),{code:'CANDIDATE_LANE_EDITION_MISMATCH'});
    }
    const candidateMetadata=candidate.metadata??{};
    const candidateValidation=candidate.validation??candidateMetadata.validation??{};
    if(lane==='cold'&&candidateValidation.coldEvaluation?.overall!=='pass') {
      throw Object.assign(new Error('Cold candidate requires a passing cold-lane evaluation before it can be marked ready.'),{code:'COLD_EVALUATION_REQUIRED'});
    }
    const parent=this.db.prepare('SELECT provider_id FROM dual_jobs WHERE id=?').get(parentId);
    if(!parent||this.latestProviderJob(parent.provider_id)!==parentId)throw Error('A newer provider job superseded this candidate.');
    const id=randomUUID(); const fileManifest=candidate.file_manifest??candidate.fileManifest??null; const metadata=candidate.metadata??null;
    const live=this.published(parent.provider_id);
    const superseded=candidate.edition==='text'&&live?.job_id===parentId&&live?.edition==='screenshots';
    const fields={state:superseded?'superseded':candidate.state??'candidate_ready',path:candidate.path??candidate.candidatePath??null,edition:candidate.edition??null,version:candidate.version??null,sha256:candidate.sha256??null,predecessor_sha:candidate.predecessor_sha??candidate.predecessorSha??null,merged_base_sha:candidate.merged_base_sha??candidate.mergedBaseSha??null,base_sha:candidate.base_sha??candidate.baseSha??null,head_sha:candidate.head_sha??candidate.headSha??null,pr_number:candidate.pr_number??candidate.prNumber??null,pr_url:candidate.pr_url??candidate.prUrl??null,branch:candidate.branch??null,file_manifest:fileManifest?JSON.stringify(fileManifest):null,metadata:metadata?JSON.stringify(metadata):null};
    this.db.prepare(`INSERT INTO candidates(id,parent_id,lane,state,path,edition,version,sha256,predecessor_sha,merged_base_sha,base_sha,head_sha,pr_number,pr_url,branch,file_manifest,metadata,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,parentId,lane,fields.state,fields.path,fields.edition,fields.version,fields.sha256,fields.predecessor_sha,fields.merged_base_sha,fields.base_sha,fields.head_sha,fields.pr_number,fields.pr_url,fields.branch,fields.file_manifest,fields.metadata,now,now);
    this.db.prepare(`UPDATE job_paths SET candidate_id=?,state=?,progress=?,phase_updated_at=?,activity_at=?,updated_at=?,lease_owner=NULL,lease_until=NULL,error=NULL,error_code=NULL,error_stage=NULL WHERE parent_id=? AND lane=? AND lease_owner=? AND lease_until>?`).run(id,superseded?'complete':'candidate_ready',superseded?'Candidate superseded by the live screenshots edition.':'Candidate passed review and is ready for publication.',now,now,now,parentId,lane,owner,now);
    this.updateColdProjection(parentId,{state:superseded?'complete':'candidate_ready',progress:superseded?'Candidate superseded by the live screenshots edition.':'Candidate passed review and is ready for publication.',phase_updated_at:now,activity_at:now,lease_owner:null,lease_until:null,error:null},now,lane);
    this.syncDualParent(parentId,now);
    return this.candidate(parentId,lane);
  }); }
  candidate(parentId,lane) {
    const row=this.db.prepare('SELECT * FROM candidates WHERE parent_id=? AND lane=? ORDER BY created_at DESC LIMIT 1').get(parentId,lane);
    if (!row) return null;
    return {...row,file_manifest:row.file_manifest?JSON.parse(row.file_manifest):null,metadata:row.metadata?JSON.parse(row.metadata):null};
  }
  publicationJobs() {
    const rows=this.db.prepare(`SELECT d.id FROM dual_jobs d JOIN dual_publications p ON p.parent_id=d.id
      LEFT JOIN candidates h ON h.id=(SELECT id FROM candidates WHERE parent_id=d.id AND lane='hot' ORDER BY created_at DESC LIMIT 1)
      LEFT JOIN candidates c ON c.id=(SELECT id FROM candidates WHERE parent_id=d.id AND lane='cold' ORDER BY created_at DESC LIMIT 1)
      LEFT JOIN published l ON l.provider_id=d.provider_id
      WHERE d.id=(SELECT newest.id FROM jobs newest WHERE newest.provider_id=d.provider_id ORDER BY newest.created_at DESC,newest.rowid DESC LIMIT 1)
        AND (p.state IN ('awaiting_remote','awaiting_merge','merged','awaiting_deploy')
        OR (h.state='candidate_ready' AND (c.state='candidate_ready' OR d.kind='new' OR p.state IN ('failed','idle','preparing','publishing')))
        OR (c.state='candidate_ready' AND p.state IN ('failed','idle','preparing','publishing'))
        OR (p.state='confirmed' AND l.job_id=d.id AND l.edition='text' AND c.edition='screenshots' AND c.state='candidate_ready'))
      ORDER BY d.created_at`).all();
    return rows.map(row=>this.getDualJob(row.id));
  }
  claimInvalidPublication(parentId,owner,leaseMs) { return this.transaction(() => {
    const now=Date.now();
    const publication=this.db.prepare('SELECT * FROM dual_publications WHERE parent_id=?').get(parentId);
    if(!publication||!['publishing','awaiting_remote','awaiting_merge','merged','awaiting_deploy'].includes(publication.state)||['hot','cold'].includes(publication.lane))return false;
    const providerId=this.db.prepare('SELECT provider_id FROM dual_jobs WHERE id=?').get(parentId)?.provider_id;
    if(!providerId||this.latestProviderJob(providerId)!==parentId)return false;
    if(publication.lease_owner&&publication.lease_until>now&&publication.lease_owner!==owner)return false;
    return this.db.prepare('UPDATE dual_publications SET lease_owner=?,lease_until=?,updated_at=? WHERE parent_id=?').run(owner,now+leaseMs,now,parentId).changes===1;
  }); }
  claimPublication(parentId,owner,leaseMs,lane=null) { return this.transaction(() => {
    const now=Date.now(); const publication=this.db.prepare('SELECT * FROM dual_publications WHERE parent_id=?').get(parentId); if (!publication) return null;
    const providerId=this.db.prepare('SELECT provider_id FROM dual_jobs WHERE id=?').get(parentId)?.provider_id;
    if(!providerId||this.latestProviderJob(providerId)!==parentId)return null;
    if (publication.lease_owner&&publication.lease_until>now&&publication.lease_owner!==owner) return null;
    const candidates=this.getDualJob(parentId)?.candidates??{};
    const reconciling=['awaiting_remote','awaiting_merge','merged','awaiting_deploy'].includes(publication.state);
    let selected=lane;
    if (!selected) selected=reconciling?publication.lane:candidates.cold?.state==='candidate_ready'?'cold':candidates.hot?.state==='candidate_ready'?'hot':publication.lane;
    if (!['hot','cold'].includes(selected)) return null;
    const live=this.published(providerId);
    const upgrade=publication.state==='confirmed'&&selected==='cold'&&candidates.cold?.state==='candidate_ready'&&candidates.cold?.edition==='screenshots'&&live?.job_id===parentId&&live?.edition==='text';
    if (!reconciling&&!upgrade&&!['idle','preparing','failed','publishing'].includes(publication.state)) return null;
    const nextState=reconciling?publication.state:'publishing';
    this.db.prepare('UPDATE dual_publications SET state=?,lane=?,lease_owner=?,lease_until=?,updated_at=? WHERE parent_id=?').run(nextState,selected,owner,now+leaseMs,now,parentId);
    this.syncDualParent(parentId,now);
    return this.getDualJob(parentId);
  }); }
  heartbeatPublication(parentId,owner,leaseMs) { const now=Date.now(); return this.db.prepare(`UPDATE dual_publications SET lease_until=?,updated_at=? WHERE parent_id=? AND lease_owner=? AND lease_until>?`).run(now+leaseMs,now,parentId,owner,now).changes===1; }
  setPublication(parentId,owner,fields) { return this.transaction(() => {
    const allowed=['state','lane','pr_number','prNumber','pr_url','prUrl','head_sha','headSha','predecessor_sha','predecessorSha','merged_base_sha','mergedBaseSha','base_sha','baseSha','branch','edition','version','file_manifest','fileManifest','error','result','title','slug','url'];
    const keys=Object.keys(fields);if(!keys.length||keys.some(k=>!allowed.includes(k)))throw Error('Invalid publication update');
    const now=Date.now();const publication=this.db.prepare('SELECT * FROM dual_publications WHERE parent_id=?').get(parentId);
    if(!publication||publication.lease_owner!==owner||publication.lease_until<=now)throw Error('Publication lease lost');
    const dbKeys=keys.filter(k=>!['title','slug','url'].includes(k));
    const dbMap={prNumber:'pr_number',prUrl:'pr_url',headSha:'head_sha',predecessorSha:'predecessor_sha',mergedBaseSha:'merged_base_sha',baseSha:'base_sha',fileManifest:'file_manifest',result:'result'};
    const values=dbKeys.map(k=>['file_manifest','fileManifest','result'].includes(k)&&fields[k]&&typeof fields[k]==='object'?JSON.stringify(fields[k]):fields[k]);
    const stateChanged=keys.includes('state')&&fields.state!==publication.state;
    if(dbKeys.length||stateChanged) this.db.prepare(`UPDATE dual_publications SET ${dbKeys.map(k=>`${dbMap[k]??k}=?`).join(',')}${stateChanged?`${dbKeys.length?',':''}phase_updated_at=?`:''}${dbKeys.length||stateChanged?',':''}updated_at=? WHERE parent_id=?`).run(...values,...(stateChanged?[now]:[]),now,parentId);
    const updated=this.db.prepare('SELECT * FROM dual_publications WHERE parent_id=?').get(parentId);
    if(fields.state==='confirmed') {
      const parent=this.db.prepare('SELECT * FROM dual_jobs WHERE id=?').get(parentId);
      if(this.latestProviderJob(parent.provider_id)!==parentId)throw Error('A newer provider job superseded this publication.');
      const previous=this.published(parent.provider_id);
      const slug=fields.slug??parent.slug,title=fields.title??parent.name,url=fields.url??previous?.url;
      if(!url)throw Error('Confirmed publication requires a public URL');
      this.upsertPublished({provider_id:parent.provider_id,slug,title,url,job_id:parentId,edition:fields.edition??updated.edition,version:fields.version??updated.version});
      const selected=fields.lane??updated.lane;
      if(selected&&['hot','cold'].includes(selected)) {
        this.db.prepare("UPDATE job_paths SET state='complete',progress='This lane is live.',lease_owner=NULL,lease_until=NULL,updated_at=? WHERE parent_id=? AND lane=?").run(now,parentId,selected);
        this.updateColdProjection(parentId,{state:'complete',progress:'This lane is live.',lease_owner:null,lease_until:null},now,selected);
        if(selected==='cold'&&updated.edition==='screenshots') {
          this.db.prepare("UPDATE candidates SET state='superseded',updated_at=? WHERE parent_id=? AND lane='hot' AND state='candidate_ready'").run(now,parentId);
          this.db.prepare("UPDATE job_paths SET state=CASE WHEN state='candidate_ready' THEN 'complete' ELSE 'skipped' END,progress='Superseded by the live screenshots edition.',lease_owner=NULL,lease_until=NULL,updated_at=? WHERE parent_id=? AND lane='hot' AND state IN ('queued','candidate_ready')").run(now,parentId);
        }
      }
    }
    const finalState=fields.state;
    if(finalState&&['confirmed','failed','blocked','awaiting_remote'].includes(finalState))
      this.db.prepare('UPDATE dual_publications SET lease_owner=NULL,lease_until=NULL,updated_at=? WHERE parent_id=?').run(now,parentId);
    this.syncDualParent(parentId,now);
    return this.getDualJob(parentId);
  }); }
  confirmedPublication(parentId,owner,fields) { return this.setPublication(parentId,owner,{...fields,state:'confirmed'}); }
  guideHealth() {
    const now=Date.now();
    const hot=this.db.prepare("SELECT COUNT(*) AS count,MIN(p.created_at) AS oldest_at FROM job_paths p WHERE p.lane='hot' AND p.state='queued'").get();
    const cleanup=this.db.prepare("SELECT COUNT(*) AS count,MIN(COALESCE(p.phase_updated_at,p.updated_at)) AS oldest_at FROM job_paths p WHERE p.lane='cold' AND p.state='cleanup_pending' UNION ALL SELECT COUNT(*) AS count,MIN(COALESCE(j.phase_updated_at,j.updated_at)) AS oldest_at FROM jobs j WHERE j.id NOT IN (SELECT id FROM dual_jobs) AND j.state='cleanup_pending'").all();
    const failed=this.db.prepare("SELECT p.lane,COUNT(*) AS count FROM job_paths p WHERE p.state='failed' GROUP BY p.lane").all();
    const waiting=this.db.prepare("SELECT COUNT(*) AS count,MIN(COALESCE(p.phase_updated_at,p.updated_at)) AS oldest_at FROM dual_publications p JOIN dual_jobs d ON d.id=p.parent_id WHERE p.state IN ('merged','awaiting_deploy')").get();
    const failedWithoutGuide=this.db.prepare(`WITH all_jobs AS (
        SELECT provider_id,state,created_at,updated_at FROM dual_jobs
        UNION ALL SELECT j.provider_id,j.state,j.created_at,j.updated_at FROM jobs j WHERE j.id NOT IN (SELECT id FROM dual_jobs)
      ) SELECT COUNT(*) AS count,MIN(current.updated_at) AS oldest_at FROM all_jobs current
      WHERE current.state='failed' AND NOT EXISTS(SELECT 1 FROM published l WHERE l.provider_id=current.provider_id)
        AND current.created_at=(SELECT MAX(previous.created_at) FROM all_jobs previous WHERE previous.provider_id=current.provider_id)`).get();
    const coldCleanup=cleanup.reduce((a,b)=>({count:a.count+b.count,oldest_at:a.oldest_at==null?b.oldest_at:b.oldest_at==null?a.oldest_at:Math.min(a.oldest_at,b.oldest_at)}),{count:0,oldest_at:null});
    const hotFailed=failed.find(r=>r.lane==='hot')?.count??0,coldFailed=failed.find(r=>r.lane==='cold')?.count??0;
    const metric=(row)=>({count:row.count,oldestAt:row.oldest_at??null,oldestAgeMs:row.oldest_at==null?null:Math.max(0,now-row.oldest_at)});
    return {pendingHot:metric(hot),coldCleanup:metric(coldCleanup),failed:{hot:hotFailed,cold:coldFailed,total:hotFailed+coldFailed},failedWithoutGuide:metric(failedWithoutGuide),waitingDeploy:metric(waiting)};
  }
  providerJob(id) {
    return this.db.prepare("SELECT * FROM jobs WHERE provider_id=? ORDER BY CASE WHEN state IN ('queued','researching','generating','reviewing','cleanup_pending','approved','publishing','awaiting_merge') THEN 0 ELSE 1 END, created_at DESC, rowid DESC LIMIT 1").get(id);
  }
  claim(owner, leaseMs) { return this.transaction(() => {
    const now=Date.now();
    // A lease timeout is a cleanup handoff, never permission to start a second browser session.
    this.db.prepare("UPDATE jobs SET state='cleanup_pending',progress='The previous worker stopped responding. Reconnecting to its Codex session to close the browser safely.',phase_updated_at=?,updated_at=?,lease_owner=NULL,lease_until=NULL WHERE id NOT IN (SELECT id FROM dual_jobs) AND state IN ('researching','generating','reviewing','publishing') AND lease_until<?").run(now,now,now);
    const cleanup=this.db.prepare("SELECT * FROM jobs WHERE id NOT IN (SELECT id FROM dual_jobs) AND state='cleanup_pending' AND (lease_until IS NULL OR lease_until<?) ORDER BY created_at,rowid LIMIT 1").get(now);
    if (cleanup) {
      this.db.prepare("UPDATE jobs SET lease_owner=?,lease_until=?,updated_at=? WHERE id=? AND state='cleanup_pending' AND (lease_until IS NULL OR lease_until<?)").run(owner,now+leaseMs,now,cleanup.id,now);
      return this.getJob(cleanup.id);
    }
    if (this.db.prepare("SELECT id FROM jobs WHERE id NOT IN (SELECT id FROM dual_jobs) AND state='failed' AND error LIKE '%lease expired%' LIMIT 1").get()) return null;
    if (this.db.prepare("SELECT id FROM jobs WHERE id NOT IN (SELECT id FROM dual_jobs) AND state IN ('researching','generating','reviewing','publishing','cleanup_pending') LIMIT 1").get()) return null;
    if (this.db.prepare("SELECT parent_id FROM job_paths WHERE lane='cold' AND state IN ('researching','generating','reviewing','publishing','cleanup_pending') LIMIT 1").get()) return null;
    const job=this.db.prepare("SELECT * FROM jobs WHERE id NOT IN (SELECT id FROM dual_jobs) AND state IN ('queued','approved') ORDER BY created_at, rowid LIMIT 1").get(); if (!job) return null;
    const next=job.state==='approved'?'publishing':'researching';
    this.db.prepare("UPDATE jobs SET state=?,progress=?,phase_updated_at=?,activity_at=?,lease_owner=?,lease_until=?,updated_at=?,attempts=attempts+1 WHERE id=?").run(next,next==='researching'?'Worker claimed the job; preparing the isolated Codex run.':'Worker claimed the validated candidate; preparing publication.',now,now,owner,now+leaseMs,now,job.id); return this.getJob(job.id);
  }); }
  heartbeat(id,owner,leaseMs) {const now=Date.now(); const changed=this.db.prepare("UPDATE jobs SET lease_until=? WHERE id=? AND lease_owner=? AND lease_until>? AND state IN ('researching','generating','reviewing','publishing','cleanup_pending')").run(now+leaseMs,id,owner,now).changes===1; if(changed){this.db.prepare("UPDATE job_paths SET lease_until=?,updated_at=? WHERE parent_id=? AND lane='cold' AND lease_owner=? AND lease_until>? AND state IN ('researching','generating','reviewing','publishing','cleanup_pending')").run(now+leaseMs,now,id,owner,now);} return changed;}
  renewExpiredLease(id, owner, expiredAt, leaseMs, expectedState) {
    const now=Date.now();
    // Only the still-owning worker can renew the exact expired lease after a confirmed macOS wake.
    const changed=this.db.prepare(`
      UPDATE jobs SET lease_until=?
      WHERE id=? AND lease_owner=? AND lease_until=? AND lease_until<=?
      AND state=? AND state IN ('researching','generating','reviewing','publishing','cleanup_pending')
    `).run(now+leaseMs,id,owner,expiredAt,now,expectedState).changes===1;
    if(changed)this.db.prepare("UPDATE job_paths SET lease_until=?,updated_at=? WHERE parent_id=? AND lane='cold' AND lease_owner=? AND lease_until=? AND lease_until<=? AND state=?").run(now+leaseMs,now,id,owner,expiredAt,now,expectedState);
    return changed;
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
