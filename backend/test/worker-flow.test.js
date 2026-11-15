import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,mkdir,utimes,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {processJob,cleanupWorkspaces,eventLabel} from '../src/worker.js';

test('validated generation proceeds directly to publication without an approval pause',async()=>{
 const work=await mkdtemp(path.join(tmpdir(),'worker-flow-')); const events=[]; const job={id:'job',slug:'example',state:'researching'};
 const store={update(id,owner,fields){events.push(fields.state);},heartbeat(){return true;}};
 const github={async publish(){events.push('pr');return {number:1,url:'https://example.test/pr',sha:'sha'};}};
 try {await processJob(job,{store,github,config:{work,leaseMs:120000},owner:'worker',runCodex:async()=>events.push('codex'),inspectCandidate:async()=>{events.push('validate');return {ok:true,sha256:'hash'};}}); assert.deepEqual(events,['generating','codex','reviewing','validate','publishing','validate','pr','awaiting_merge']);} finally {await rm(work,{recursive:true,force:true});}
});
test('failed validation never publishes',async()=>{
 const work=await mkdtemp(path.join(tmpdir(),'worker-flow-')); const events=[]; const job={id:'job',slug:'example',state:'researching'};
 try {await processJob(job,{store:{update(id,owner,fields){events.push(fields.state);},heartbeat(){return true;}},github:{async publish(){events.push('pr');}},config:{work,leaseMs:120000},owner:'worker',runCodex:async()=>{},inspectCandidate:async()=>{throw Error('Invalid guide');}});assert.deepEqual(events,['generating','reviewing','failed']);} finally {await rm(work,{recursive:true,force:true});}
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
