import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {processJob} from '../src/worker.js';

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
