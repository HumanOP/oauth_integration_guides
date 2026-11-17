import test from 'node:test';
import assert from 'node:assert/strict';
import { publicJob } from '../src/public-job.js';

const row={id:'job-id',provider_id:'discord',slug:'discord',name:'Discord',kind:'retry',state:'queued',created_at:1,updated_at:2};

test('public job serialization is safe when called more than once',()=>{
  const once=publicJob({...row,execution:'{"command":{"executable":"codex"}}'});
  const twice=publicJob({...row,execution:once.execution});
  assert.deepEqual(twice.execution,once.execution);
});

test('malformed historical execution data does not break a request response',()=>{
  assert.doesNotThrow(()=>publicJob({...row,execution:'[object Object]'}));
  assert.equal('execution' in publicJob({...row,execution:'[object Object]'}),false);
});
