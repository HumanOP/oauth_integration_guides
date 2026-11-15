import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,mkdir,utimes,access,writeFile,chmod} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {processJob,cleanupWorkspaces,eventLabel,runCodex,missingGuideReason} from '../src/worker.js';
import {validatePackage} from '../src/validate.js';
import {publicJob} from '../src/public-job.js';

test('validated generation proceeds directly to publication without an approval pause',async()=>{
 const work=await mkdtemp(path.join(tmpdir(),'worker-flow-')); const events=[]; const job={id:'job',slug:'example',state:'researching'};
 const store={update(id,owner,fields){if(fields.state)events.push(fields.state);},heartbeat(){return true;}};
 const github={async publish(){events.push('pr');return {number:1,url:'https://example.test/pr',sha:'sha'};}};
 try {await processJob(job,{store,github,config:{work,leaseMs:120000},owner:'worker',runCodex:async(_job,dir)=>{events.push('codex');await mkdir(path.join(dir,'output','example','images'),{recursive:true});await writeFile(path.join(dir,'output','example','guide.mdx'),'---\ntitle: Example\norder: 1\ndestination: internal\nreadTime: 1\ndraft: true\ntoc: []\n---\n');},inspectCandidate:async()=>{events.push('validate');return {ok:true,sha256:'hash'};}}); assert.deepEqual(events,['generating','codex','reviewing','validate','publishing','validate','pr','awaiting_merge']);} finally {await rm(work,{recursive:true,force:true});}
});
test('failed validation never publishes',async()=>{
 const work=await mkdtemp(path.join(tmpdir(),'worker-flow-')); const events=[]; const job={id:'job',slug:'example',state:'researching'};
 try {await processJob(job,{store:{update(id,owner,fields){if(fields.state)events.push(fields.state);},heartbeat(){return true;}},github:{async publish(){events.push('pr');}},config:{work,leaseMs:120000},owner:'worker',runCodex:async(_job,dir)=>{await mkdir(path.join(dir,'output','example','images'),{recursive:true});await writeFile(path.join(dir,'output','example','guide.mdx'),'---\ntitle: Example\norder: 1\ndestination: internal\nreadTime: 1\ndraft: true\ntoc: []\n---\n');},inspectCandidate:async()=>{throw Error('Invalid guide');}});assert.deepEqual(events,['generating','reviewing','failed']);} finally {await rm(work,{recursive:true,force:true});}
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
test('Codex reports a locked shared Playwright profile as an actionable failure',()=>{
 const message=eventLabel({type:'item.completed',item:{type:'mcp_tool_call',server:'playwright',tool:'browser_navigate',result:{content:[{type:'text',text:'### Error\nError: Browser is already in use for the shared profile; use --isolated to run multiple instances.'}]}}});
 assert.match(message,/shared browser profile.*already in use/i);
});

test('missing output reports a safe sign-in reason instead of a validation failure',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'codex-no-guide-')); const executable=path.join(dir,'fake-codex');
 try {
  const message='I could not access the dashboard because sign-in was blocked. No guide was written. secret-value';
  const event=JSON.stringify({type:'item.completed',item:{type:'agent_message',text:message}});
  await writeFile(executable,`#!/bin/sh\ncat >/dev/null\nprintf '%s\\n' '${event}'\n`); await chmod(executable,0o700);
  await assert.rejects(runCodex({id:'job',name:'Example',provider_id:'example',slug:'example',kind:'new'},dir,{executable}),/final message mentions sign-in or account access/);
  const safe=missingGuideReason(message); assert.doesNotMatch(safe,/secret-value/);
  assert.equal(publicJob({error:safe}).error,safe);
  assert.match(missingGuideReason('MFA requires a code'),/MFA or account verification/);
  assert.match(missingGuideReason('No guide was created'),/completed without producing/);
 } finally {await rm(dir,{recursive:true,force:true});}
});

test('a documentation-based guide without screenshots can finish and validate',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'codex-doc-guide-')); const executable=path.join(dir,'fake-codex');
 try {
  const mdx='---\ntitle: Example\norder: 1000\ndestination: internal\nreadTime: 2\ndraft: true\ntoc:\n  - id: setup\n    label: Setup\n---\n<section className="guide-content-section" aria-labelledby="setup">\n<h2 id="setup">Setup</h2>\n<p>Follow the provider documentation.</p>\n</section>\n';
  const event=JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'MFA blocked portal access; wrote a documentation-based guide.'}});
  await writeFile(executable,`#!/bin/sh\ncat >/dev/null\ncd "$(dirname "$0")" || exit 1\nmkdir -p output/example/images\ncat > output/example/guide.mdx <<'GUIDE'\n${mdx}GUIDE\nprintf '%s\\n' '${event}'\n`); await chmod(executable,0o700);
  await runCodex({id:'job',name:'Example',provider_id:'example',slug:'example',kind:'new'},dir,{executable});
  assert.deepEqual((await validatePackage(path.join(dir,'output','example'),'example')).errors,[]);
 } finally {await rm(dir,{recursive:true,force:true});}
});
