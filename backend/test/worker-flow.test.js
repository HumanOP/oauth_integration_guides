import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,mkdir,utimes,access,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import {processJob,cleanupWorkspaces,eventLabel,runCodex,missingGuideReason} from '../src/worker.js';
import {validatePackage} from '../src/validate.js';
import {publicJob} from '../src/public-job.js';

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

test('validated generation proceeds directly to publication without an approval pause',async()=>{
 const work=await mkdtemp(path.join(tmpdir(),'worker-flow-')); const events=[]; const job={id:'job',slug:'example',state:'researching'};
 const store={update(id,owner,fields){if(fields.state)events.push(fields.state);},heartbeat(){return true;}};
 const github={async publish(){events.push('pr');return {number:1,url:'https://example.test/pr',sha:'sha'};}};
 try {await processJob(job,{store,github,config:{work,leaseMs:120000},owner:'worker',runCodex:async(_job,dir)=>{events.push('codex');await mkdir(path.join(dir,'output','example','images'),{recursive:true});await writeFile(path.join(dir,'output','example','guide.mdx'),authoredDraft);},buildScreenshotCaptures:async()=>0,buildWalkthrough:async()=>({screenshotCount:0,primaryPathCount:0}),inspectCandidate:async()=>{events.push('validate');return {ok:true,sha256:'hash'};},renderCandidate:async()=>{events.push('render');}}); assert.deepEqual(events,['generating','codex','reviewing','validate','render','publishing','validate','pr','awaiting_merge']);} finally {await rm(work,{recursive:true,force:true});}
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
  assert.match(prompt,/screenshotBlocker field/);
  assert.match(prompt,/ACCESS REQUIRED:[\s\S]*first affected step/);
  assert.match(prompt,/source_policy:[\s\S]*official documentation[\s\S]*community-reported/);
  assert.match(prompt,/complete current official scope\/permission inventory/);
  assert.match(prompt,/exactly one corresponding non-provider setupPlan item/);
  assert.match(prompt,/## Browser observations and retries[\s\S]*## Draft handoff/);
  for(const section of ['FRONTMATTER SCHEMA','SETUP PLAN SCHEMA','EXAMPLE GUIDE (PLACEHOLDER)','EXAMPLE SETUP PLAN (PLACEHOLDER)','SCREENSHOT MANIFEST TEMPLATE']) {
   assert.ok(prompt.includes(section));
  }
  assert.deepEqual((await validatePackage(path.join(dir,'output','example'),'example')).errors,[]);
 } finally {await rm(dir,{recursive:true,force:true});}
});
