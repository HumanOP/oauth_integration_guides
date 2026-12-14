import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,mkdir,utimes,access,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import {processJob,processPathJob,cleanupWorkspaces,eventLabel,runCodex,missingGuideReason} from '../src/worker.js';
import { Store } from '../src/store.js';
import { repo } from '../src/config.js';
import {validatePackage} from '../src/validate.js';
import {publicJob} from '../src/public-job.js';
import {browserActivityFilename,browserSessionFilename} from '../src/playwright-capture-mcp.js';

const passingCoverage = () => ({ requiresReview: false, issues: [], counts: { captured: 0, blocked: 0 } });
const authoredDraft = `---
title: Example
order: 1
destination: internal
readTime: 1
draft: true
toc:
  - id: before-you-start
    label: Before you start
---
<p>Connect Example.</p>

<section className="guide-content-section" aria-labelledby="before-you-start">
<h2 id="before-you-start">Before you start</h2>
<p>Open the dashboard.</p>
</section>
`;

test('a valid candidate with missing research evidence fails before opening a pull request',async()=>{
 const work=await mkdtemp(path.join(tmpdir(),'worker-flow-')); const events=[]; const job={id:'job',slug:'example',state:'researching'};
 const store={update(id,owner,fields){if(fields.state)events.push(fields.state);if(fields.state==='failed')assert.match(fields.error,/research evidence is incomplete/);},heartbeat(){return true;}};
 const github={async publish(){events.push('unexpected-pr');}};
 try {await processJob(job,{store,github,config:{work,leaseMs:120000},owner:'worker',runCodex:async(_job,dir)=>{events.push('codex');await mkdir(path.join(dir,'output','example','images'),{recursive:true});await writeFile(path.join(dir,'output','example','guide.mdx'),authoredDraft);},buildScreenshotCaptures:async()=>0,buildWalkthrough:async()=>({screenshotCount:0,primaryPathCount:0}),inspectCandidate:async()=>{events.push('validate');return {ok:true,sha256:'hash'};},renderCandidate:async()=>{events.push('render');}}); assert.deepEqual(events,['generating','codex','reviewing','failed']);} finally {await rm(work,{recursive:true,force:true});}
});
test('failed validation never publishes',async()=>{
 const work=await mkdtemp(path.join(tmpdir(),'worker-flow-')); const events=[]; const job={id:'job',slug:'example',state:'researching'};
 try {await processJob(job,{store:{update(id,owner,fields){if(fields.state)events.push(fields.state);},heartbeat(){return true;}},github:{async publish(){events.push('pr');}},config:{work,leaseMs:120000},owner:'worker',runCodex:async(_job,dir)=>{await mkdir(path.join(dir,'output','example','images'),{recursive:true});await writeFile(path.join(dir,'output','example','guide.mdx'),authoredDraft);},buildScreenshotCaptures:async()=>0,buildWalkthrough:async()=>({screenshotCount:0,primaryPathCount:0}),inspectCandidate:async()=>{throw Error('Invalid guide');},renderCandidate:async()=>{throw Error('must not render invalid candidate');}});assert.deepEqual(events,['generating','reviewing','failed']);} finally {await rm(work,{recursive:true,force:true});}
});
test('lease recovery retries only after the resumed thread confirms browser close and turn completion',async()=>{
 const work=await mkdtemp(path.join(tmpdir(),'worker-cleanup-'));const job={id:'cleanup-job',slug:'example',state:'cleanup_pending',thread_id:'saved-thread'};const events=[];let row={...job,lease_owner:'worker',lease_until:Date.now()+60000};
 const store={getJob(){return row;},heartbeat(){return true;},update(_id,_owner,fields){Object.assign(row,fields);events.push(...Object.keys(fields));},completeCleanup(){if(!row.browser_closed_at||!row.cleanup_turn_completed_at)return false;row.state='failed';events.push('retryable');return true;}};
 try {await processJob(job,{store,github:{},config:{work,leaseMs:120000},owner:'worker',runCodex:async(_job,_dir,options)=>{assert.equal(options.cleanupOnly,true);await options.onSession({threadId:'saved-thread'},'saved-thread');await options.onTurnId('saved-thread','cleanup-turn');options.onBrowserClosed('saved-thread');options.onTurnCompleted('saved-thread','cleanup-turn');events.push('cleanup-turn-finished');},inspectCandidate:async()=>{throw new Error('must not validate during cleanup');}});assert.ok(events.indexOf('browser_closed_at')<events.indexOf('cleanup_turn_completed_at'));assert.ok(events.includes('retryable'));assert.equal(row.state,'failed');} finally {await rm(work,{recursive:true,force:true});}
});
test('terminal and orphan job workspaces are cleaned after retention while active work stays',async()=>{
 const work=await mkdtemp(path.join(tmpdir(),'worker-cleanup-'));const ids=['old-failed','fresh-failed','active','orphan'];
 try {
  for(const id of ids)await mkdir(path.join(work,id));
  const day=24*60*60*1000,now=20*day;
  await utimes(path.join(work,'orphan'),new Date(now-2*day),new Date(now-2*day));
  const jobs=new Map([['old-failed',{state:'failed',updated_at:now-8*day}],['fresh-failed',{state:'failed',updated_at:now-2*day}],['active',{state:'generating',updated_at:now-20*day}]]);
  await cleanupWorkspaces({work,now,db:{getJob:id=>jobs.get(id)||null}});
  await assert.rejects(access(path.join(work,'old-failed')));await assert.rejects(access(path.join(work,'orphan')));
  await access(path.join(work,'fresh-failed'));await access(path.join(work,'active'));
 } finally {await rm(work,{recursive:true,force:true});}
});
test('MCP result text does not let the backend infer or terminate Codex browser work',()=>{
 const message=eventLabel({type:'item.completed',item:{type:'mcp_tool_call',server:'playwright',tool:'browser_navigate',result:{content:[{type:'text',text:'### Error\nError: Browser is already in use for the shared profile; use --isolated to run multiple instances.'}]}}});
 assert.doesNotMatch(message,/already in use|shared browser profile/i);
});

class FakeAppServer {
 constructor({slug,mdx=null,finalMessage='Guide completed.',close=true}){this.events=new EventEmitter();this.slug=slug;this.mdx=mdx;this.finalMessage=finalMessage;this.close=close;this.cwd=null;}
 async start(){}
 async startThread({cwd}){this.cwd=cwd;return 'fake-thread';}
 async resumeThread(id,cwd){this.cwd=cwd;return id;}
 onNotification(handler){this.events.on('notification',handler);return()=>this.events.off('notification',handler);}
 async startTurn(threadId,prompt){this.prompt=prompt;const id='fake-turn';if(this.mdx)await writeFile(path.join(this.cwd,'output',this.slug,'guide.mdx'),this.mdx);setImmediate(()=>{this.events.emit('notification',{method:'item/completed',params:{item:{type:'agentMessage',text:this.finalMessage}}});if(this.close)this.events.emit('notification',{method:'item/completed',params:{item:{type:'mcpToolCall',tool:'browser_close',status:'completed',error:null}}});this.events.emit('notification',{method:'turn/completed',params:{threadId,turn:{id,status:'completed'}}});});return id;}
 async waitForTurn(){await new Promise(resolve=>setImmediate(resolve));return 'completed';}
 async cleanupThread({onTurnId}){onTurnId('fake-cleanup-turn');this.events.emit('notification',{method:'item/completed',params:{item:{type:'mcpToolCall',tool:'browser_close',status:'completed',error:null}}});return{browserClosed:true,turnCompleted:true,activeTurnId:'fake-cleanup-turn'};}
 async deleteThread(){}
}

test('the hot worker authors and validates in an isolated attempt without browser work', async t => {
  const work = await mkdtemp(path.join(tmpdir(), 'worker-hot-path-'));
  const store = new Store(':memory:');
  t.after(async () => {
    store.db.close();
    await rm(work, { recursive: true, force: true });
  });
  const provider = { id: 'example', slug: 'example', name: 'Example' };
  const { job } = store.request(provider, { dual: true });
  const hot = store.claimPath('hot-worker', 120_000, 'hot');
  const captures = [];
  let rendered = false;
  class HotAppServer extends FakeAppServer {
    async startThread(options) {
      this.overrides = options.config;
      return super.startThread(options);
    }
    async startTurn(threadId, prompt) {
      await mkdir(path.join(this.cwd, 'output', this.slug), { recursive: true });
      return super.startTurn(threadId, prompt);
    }
    async cleanupThread() { captures.push('browser cleanup'); }
  }
  const hotDraft = await readFile(path.join(repo, 'packages/guide-contract/v1/example/text-only-layout.mdx'), 'utf8');
  const appServer = new HotAppServer({ slug: provider.slug, mdx: hotDraft, close: false });
  const result = await processPathJob(hot, {
    store, owner: 'hot-worker', config: { work, leaseMs: 120_000 },
    runCodex: (active, workspace, options) => runCodex(active, workspace, { ...options, appServer }),
    assessCoverage: () => ({
      requiresReview: false, issues: [], counts: { captured: 0, blocked: 0 },
      documentedSteps: [{ routeId: 'customer-oauth', stepId: 'create-provider-app' }],
    }),
    getToolkitAuthCapabilities: async () => ({
      providerId: provider.id,
      authSchemes: ['oauth2'],
      composioManagedAuthSchemes: [],
      capabilitySource: 'local-catalog',
      capabilityFetchedAt: new Date().toISOString(),
      catalogUpdatedAt: new Date().toISOString(),
    }),
    buildScreenshotCaptures: () => captures.push('captures'),
    buildWalkthrough: () => captures.push('walkthrough'),
    renderCandidate: async () => { rendered = true; },
  });
  assert.ok(result, JSON.stringify(store.getDualJob(job.id).paths.hot));
  assert.equal(result?.edition, 'text');
  assert.equal(result.path, path.join(work, job.id, 'hot', 'attempt-000001'));
  assert.equal(store.getDualJob(job.id).paths.cold.state, 'queued');
  assert.equal(appServer.overrides.web_search, 'live');
  for (const section of ['investigate_documentation', 'compare_permissions_and_branches', 'setup_paths', 'production-readiness', 'timing_and_permissions']) {
    assert.ok(appServer.prompt.includes(section), `Missing shared section ${section}`);
  }
  assert.match(appServer.prompt,/requiresProviderSetup/);
  assert.match(appServer.prompt,/Coverage validation checks evidence shape, route\/stage\/step links, and URL format/);
  assert.match(appServer.prompt,/Shared guide artifact and evidence contract/);
  assert.doesNotMatch(appServer.prompt, /inspect_provider_flow|inspect_composio_platform|capture_and_classify|browser_and_safety|id: walkthrough|cold_screenshots|hot_selection/);
  assert.doesNotMatch(appServer.prompt, /Browser observations and retries|Screenshot capture workflow|capture_step|walkthroughStage|screenshotBlocker|SCREENSHOT MANIFEST TEMPLATE|EXAMPLE GUIDE \(LAYOUT REFERENCE\)/);
  assert.match(appServer.prompt, /<section className="guide-content-section" aria-labelledby="section-id">/);
  assert.match(appServer.prompt, /<div className="guide-step-list">/);
  assert.match(appServer.prompt, /TEXT-ONLY MDX LAYOUT EXAMPLE \(STRUCTURE ONLY/);
  assert.match(appServer.prompt, /export const setupPlan = \{[\s\S]*?\n\};/);
  assert.doesNotMatch(appServer.prompt, /Cold-lane visual and renderer contract|external_image_fallback|walkthroughPath/);
  assert.doesNotMatch(appServer.prompt, /Use observed UI|walkthrough or setup preview|walkthrough route choices|shared walkthrough/);
  assert.match(appServer.prompt, /SELECTED GUIDE SPEC SECTIONS:/);
  assert.match(appServer.prompt, /EXAMPLE SETUP PLAN \(PLACEHOLDER\)/);
  assert.equal(rendered, true);
  assert.deepEqual(captures, []);
});

test('missing output reports a safe sign-in reason instead of a validation failure',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'codex-no-guide-'));
 try {
  const message='I could not access the dashboard because sign-in was blocked. No guide was written. secret-value';
  await assert.rejects(runCodex({id:'job',name:'Example',provider_id:'example',slug:'example',kind:'new'},dir,{appServer:new FakeAppServer({slug:'example',finalMessage:message})}),/final message mentions sign-in or account access/);
  const safe=missingGuideReason(message); assert.doesNotMatch(safe,/secret-value/);
  assert.doesNotMatch(publicJob({state:'failed',error:safe}).error,/secret-value|sign-in/);
  assert.match(missingGuideReason('MFA requires a code'),/MFA or account verification/);
  assert.match(missingGuideReason('No guide was created'),/completed without producing/);
 } finally {await rm(dir,{recursive:true,force:true});}
});

test('a documentation-based guide without screenshots can finish and validate',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'codex-doc-guide-'));
 try {
  const mdx='---\ntitle: Example\norder: 1000\ndestination: internal\nreadTime: 2\ndraft: true\ntoc:\n  - id: setup\n    label: Setup\n---\n<section className="guide-content-section" aria-labelledby="setup">\n<h2 id="setup">Setup</h2>\n<p>Follow the provider documentation.</p>\n</section>\n';
  const appServer=new FakeAppServer({slug:'example',mdx,finalMessage:'MFA blocked portal access; wrote a documentation-based guide.'});
  await runCodex({id:'job',name:'Example',provider_id:'example',slug:'example',kind:'new'},dir,{appServer});
  const prompt=appServer.prompt;
  assert.match(prompt,/Leave the browser open at the end of authoring and repair turns/);
  assert.match(prompt,/Close the browser when the backend requests final cleanup/);
  assert.doesNotMatch(prompt,/before reporting the guide task complete|overrides any instruction below to close/i);
  assert.doesNotMatch(prompt,/Apply the specification's screenshot-blocker rule/);
  assert.match(prompt,/A sourced documented row can support the step without an image/);
  assert.match(prompt,/A live test is optional/);
  assert.match(prompt,/ACCESS REQUIRED:[\s\S]*first affected step/);
  assert.match(prompt,/source_policy:[\s\S]*official documentation[\s\S]*community-reported/);
  assert.match(prompt,/complete current official scope\/permission inventory/);
  assert.match(prompt,/exactly one corresponding non-provider setupPlan item/);
  assert.match(prompt,/## Browser observations and retries[\s\S]*## Draft handoff/);
  assert.match(prompt,/inspect_provider_flow[\s\S]*inspect_composio_platform[\s\S]*capture_and_classify/);
  assert.match(prompt,/GUIDE SPECIFICATION:/);
  assert.doesNotMatch(prompt,/generation_lanes|hot_text_only|cold_screenshots|## Generation lanes/);
  for(const section of ['FRONTMATTER SCHEMA','SETUP PLAN SCHEMA','EXAMPLE GUIDE (LAYOUT REFERENCE)','EXAMPLE SETUP PLAN (PLACEHOLDER)','SCREENSHOT MANIFEST TEMPLATE']) {
   assert.ok(prompt.includes(section));
  }
  assert.match(prompt,/## Shared MDX and publishing contract/);
  assert.match(prompt,/## Cold-lane visual and renderer contract/);
  assert.match(prompt,/## Screenshot capture workflow/);
  assert.doesNotMatch(prompt,/TEXT-ONLY MDX LAYOUT EXAMPLE \(STRUCTURE ONLY/);
  assert.deepEqual((await validatePackage(path.join(dir,'output','example'),'example')).errors,[]);
 } finally {await rm(dir,{recursive:true,force:true});}
});

for (const scenario of ['lid sleep','awake stall','cleanup claimed by another worker']) {
  test(`expired lease recovery: ${scenario}`,async()=>{
    const {Store}=await import('../src/store.js');
    const {sleepAcrossLease}=await import('../src/macos-sleep.js');
    const work=await mkdtemp(path.join(tmpdir(),'worker-wake-'));
    const store=new Store(':memory:');
    const requested=store.request({id:'example',slug:'example',name:'Example'}).job;
    const job=store.claim('worker',120_000);
    let checks=0, closed=0, reviewed=0, published=0;
    try {
      await processJob(job,{
        store,config:{work,leaseMs:120_000},owner:'worker',
        evaluateColdLaneCandidate:async()=>({version:1,overall:'pass',summary:'Fixture passed.',checks:[]}),
        detectMacSleep:({leaseUntil,leaseMs,observedAt})=>{
          if (scenario!=='lid sleep') return null;
          const stamp=at=>new Date(at).toISOString().slice(0,19).replace('T',' ')+' +0000';
          return sleepAcrossLease(
            `${stamp(leaseUntil-60_000)} Sleep Entering Sleep state due to 'Clamshell Sleep'\n`+
            `${stamp(observedAt-1000)} Wake Wake from Deep Idle`,
            {leaseUntil,leaseMs,observedAt});
        },
        runCodex:async(_job,dir,options)=>{
          await writeFile(path.join(dir,'output','example','guide.mdx'),authoredDraft);
          await options.onSession({
            recheckAfterWake:async()=>{checks++;},
            stopAndClose:async()=>{closed++;return {activeTurnId:'cleanup-turn'};},
          },'original-thread');
          const originalNow=Date.now;
          try {
            const now=Date.now()+125_000;
            Date.now=()=>now;
            if (scenario==='cleanup claimed by another worker') {
              assert.equal(store.claim('other-worker',120_000).state,'cleanup_pending');
            }
            assert.equal(await options.shouldStop(),scenario!=='lid sleep');
            if (scenario==='lid sleep') await options.validateCandidate();
          } finally {
            Date.now=originalNow;
          }
        },
        buildScreenshotCaptures:async()=>{},buildWalkthrough:async()=>{},assessCoverage:passingCoverage,
        inspectCandidate:async()=>({ok:true,sha256:'draft'}),
        renderCandidate:async()=>{reviewed++;},
        github:{publish:async()=>{published++;return {number:1,url:'https://example.test/pr',sha:'sha'};}},
      });
      const result=store.getJob(requested.id);
      if (scenario==='lid sleep') {
        assert.deepEqual([checks,closed,reviewed,published],[1,0,1,1]);
        assert.equal(result.state,'awaiting_merge');
      } else if (scenario==='awake stall') {
        assert.deepEqual([checks,closed,reviewed,published],[0,1,0,0]);
        assert.equal(result.state,'queued');
        assert.equal(result.checkpoint,'research');
      } else {
        assert.deepEqual([checks,closed,reviewed,published],[0,0,0,0]);
        assert.equal(result.state,'cleanup_pending');
        assert.equal(result.lease_owner,'other-worker');
        await access(path.join(work,job.id,'output','example','guide.mdx'));
      }
    } finally {
      store.db.close();
      await rm(work,{recursive:true,force:true});
    }
  });
}

for (const scenario of ['full wake','maintenance wake','unconfirmed close','awake stall','reclaimed by another worker']) {
  test(`cleanup lease recovery: ${scenario}`,async()=>{
    const {Store}=await import('../src/store.js');
    const work=await mkdtemp(path.join(tmpdir(),'worker-cleanup-wake-'));
    const store=new Store(':memory:');
    const {id}=store.request({id:'example',slug:'example',name:'Example'}).job;
    const leaseMs=120_000;
    store.claim('worker',leaseMs);
    store.update(id,'worker',{thread_id:'saved-thread'});
    store.beginCleanup(id,'worker',leaseMs);
    const job=store.getJob(id);
    const originalNow=Date.now;
    const hasWake=scenario!=='awake stall';
    let detections=0;
    try {
      await processJob(job,{
        store,owner:'worker',config:{work,leaseMs},
        detectMacSleep:({leaseUntil,observedAt})=>{
          detections++;
          return hasWake?{
            asleepAt:leaseUntil-60_000,wokeAt:observedAt-1_000,maintenance:scenario==='maintenance wake',
          }:null;
        },
        runCodex:async(_job,dir,options)=>{
          await writeFile(path.join(dir,'research-notes.md'),'Existing research');
          await options.onSession({
            recheckAfterWake:()=>assert.fail('Cleanup must not steer the authoring turn'),
            stopAndClose:()=>assert.fail('Lease loss must not start a second cleanup'),
          },'saved-thread');
          Date.now=()=>job.lease_until+2_000;
          if(scenario==='reclaimed by another worker') store.claim('other-worker',leaseMs);
          options.onTurnId('saved-thread','cleanup-turn');
          if(scenario!=='unconfirmed close') options.onBrowserClosed('saved-thread');
          options.onTurnCompleted('saved-thread','cleanup-turn');
        },
      });
      const result=store.getJob(id);
      assert.equal(detections,scenario==='reclaimed by another worker'?0:1);
      if(scenario==='full wake'||scenario==='maintenance wake') {
        assert.ok(result.browser_closed_at && result.cleanup_turn_completed_at);
        assert.equal(result.state,'queued');
      } else {
        assert.equal(result.state,'cleanup_pending');
        assert.equal(result.browser_closed_at,null);
        assert.equal(Boolean(result.cleanup_turn_completed_at),scenario==='unconfirmed close');
        assert.equal(result.thread_id,'saved-thread');
        assert.equal(result.lease_owner,scenario==='reclaimed by another worker'?'other-worker':'worker');
      }
    } finally {
      Date.now=originalNow;
      store.db.close();
      await rm(work,{recursive:true,force:true});
    }
  });
}

for (const checkpoint of ['research','authored','validated']) {
  test(`same job resumes from a ${checkpoint} checkpoint after verified cleanup`, async()=>{
    const {Store}=await import('../src/store.js');
    const work=await mkdtemp(path.join(tmpdir(),'worker-checkpoint-'));
    const database=path.join(work,'jobs.sqlite');
    let store=new Store(database);
    const {id}=store.request({id:'example',slug:'example',name:'Example'}).job;
    store.claim('previous-worker',120_000);
    const workspace=path.join(work,id);
    const output=path.join(workspace,'output','example');
    await mkdir(output,{recursive:true});
    await writeFile(path.join(workspace,'research-notes.md'),'Existing research');
    await writeFile(path.join(workspace,'.capture-manifest.json'),JSON.stringify({schema_version:1,viewport:{width:1600,height:900},captures:[]}));
    if(checkpoint==='authored') await writeFile(path.join(workspace,'.guide-authored-checkpoint.mdx'),authoredDraft);
    if(checkpoint!=='research') await writeFile(path.join(output,'guide.mdx'),'Previously generated');
    store.update(id,'previous-worker',{
      checkpoint,thread_id:'old-thread',active_turn_id:'old-turn',
      ...(checkpoint==='validated'?{validation:JSON.stringify({ok:true,rendered:true,sha256:'fingerprint'})}:{}),
    });
    store.db.prepare('UPDATE jobs SET lease_until=0 WHERE id=?').run(id);
    const events=[];
    const deps={
      store,owner:'recovery-worker',config:{work,leaseMs:120_000},
      evaluateColdLaneCandidate:async()=>({version:1,overall:'pass',summary:'Fixture passed.',checks:[]}),
      runCodex:async(job,dir,options)=>{
        if(options.cleanupOnly) {
          events.push('cleanup');
          assert.equal(job.thread_id,'old-thread');
          options.onBrowserClosed('old-thread');
          options.onTurnCompleted('old-thread','cleanup-turn');
        } else {
          events.push('authoring');
          assert.equal(job.thread_id,null);
          assert.equal(job.recovery_count,1);
          assert.equal(await readFile(path.join(dir,'research-notes.md'),'utf8'),'Existing research');
          await access(path.join(dir,'.capture-manifest.json'));
          await writeFile(path.join(output,'guide.mdx'),authoredDraft);
        }
      },
      buildScreenshotCaptures:async()=>{
        assert.equal(await readFile(path.join(output,'guide.mdx'),'utf8'),authoredDraft);
      },
      buildWalkthrough:async()=>{},
      assessCoverage:passingCoverage,
      inspectCandidate:async()=>({ok:true,sha256:'fingerprint'}),
      renderCandidate:async()=>{events.push('review');},
      github:{publish:async(job)=>{assert.equal(job.id,id);events.push('publish');return {number:1,url:'https://example.test/pr',sha:'sha'};}},
    };
    try {
      await processJob(store.claim('recovery-worker',120_000),deps);
      const queued=store.getJob(id);
      assert.equal(queued.state,checkpoint==='validated'?'approved':'queued');
      assert.equal(queued.checkpoint,checkpoint);
      await access(path.join(workspace,'.capture-manifest.json'));
      store.db.close();
      store=new Store(database);
      deps.store=store;
      await processJob(store.claim('recovery-worker',120_000),deps);
      assert.deepEqual(events,checkpoint==='research'?['cleanup','authoring','review','publish']:
        checkpoint==='authored'?['cleanup','review','publish']:['cleanup','publish']);
      assert.equal(store.getJob(id).state,'awaiting_merge');
    } finally {store.db.close();await rm(work,{recursive:true,force:true});}
  });
}

test('a missing Codex thread with no previous browser calls can complete recovery cleanup',async()=>{
  const work=await mkdtemp(path.join(tmpdir(),'worker-missing-session-'));
  const job={id:'job',slug:'example',thread_id:'old-thread',execution:{browserTransport:'capture-step-v1'}};
  const checkpoints=[];
  const app={
    async start(){},
    async resumeThread(){throw Error('Thread not found');},
    async readThread(){throw Object.assign(Error('Thread not found'),{threadMissing:true});},
    async deleteThread(){},
  };
  try {
    const result=await runCodex(job,work,{
      cleanupOnly:true,appServer:app,
      onBrowserClosed:()=>checkpoints.push('browser closed'),
      onTurnCompleted:()=>checkpoints.push('turn complete'),
    });
    assert.equal(result.browserClosed,true);
    assert.deepEqual(checkpoints,['browser closed','turn complete']);
  } finally {await rm(work,{recursive:true,force:true});}
});

test('completed authoring only closes Playwright when a browser tool may have run', async () => {
  for (const scenario of ['unreachable', 'discovery-only', 'tool-dispatched', 'legacy-session']) {
    const dir = await mkdtemp(path.join(tmpdir(), 'worker-browser-cleanup-'));
    try {
      const app = new FakeAppServer({slug:'example',mdx:authoredDraft,close:false});
      const cleanup = app.cleanupThread.bind(app);
      let closeCalls = 0;
      app.cleanupThread = async options => { closeCalls++; return cleanup(options); };
      const wait = app.waitForTurn.bind(app);
      app.waitForTurn = async () => {
        const status = await wait();
        if (scenario !== 'unreachable') {
          const saved = {id:'test-session',version:'2025-03-26',endpoint:'http://127.0.0.1:8931/mcp'};
          if (scenario !== 'legacy-session') saved.tracksBrowserActivity = true;
          await writeFile(path.join(dir,browserSessionFilename),JSON.stringify(saved));
        }
        if (scenario === 'tool-dispatched') await writeFile(path.join(dir,browserActivityFilename),'');
        return status;
      };
      const result = await runCodex({id:'job',name:'Example',provider_id:'example',slug:'example',kind:'new'},dir,{appServer:app});
      assert.equal(result.turnCompleted,true,scenario);
      assert.equal(result.browserClosed,true,scenario);
      assert.equal(closeCalls,scenario === 'tool-dispatched' || scenario === 'legacy-session' ? 1 : 0,scenario);
    } finally { await rm(dir,{recursive:true,force:true}); }
  }
});
