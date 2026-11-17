import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { providerGuideStatus } from '../src/provider-guide.js';

test('provider status is shared, read-only, and follows the active attempt', async () => {
  const store=new Store(':memory:');
  const provider={id:'discord',slug:'discord',name:'Discord'};
  const status=()=>providerGuideStatus(provider,{store,findGuide:async()=>null});
  try {
    assert.equal((await status()).status,'not_requested');
    const first=store.request(provider).job;
    assert.equal((await status()).job.id,first.id);
    assert.equal((await status()).job.state,'queued');
    assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM requests').get().count,1);
    store.db.prepare("UPDATE jobs SET state='failed',error='generation failed' WHERE id=?").run(first.id);
    assert.equal((await status()).retryAllowed,true);
    const retry=store.request(provider).job;
    assert.notEqual(retry.id,first.id);
    assert.equal((await status()).job.id,retry.id);
    store.upsertPublished({provider_id:'discord',slug:'discord',title:'Discord',url:'https://guides.test/auth/discord'});
    assert.equal((await status()).status,'available');
  } finally { store.db.close(); }
});

test('failed attempts requiring investigation do not advertise an available retry',async()=>{
  const provider={id:'discord',slug:'discord',name:'Discord'};
  for(const job of [{state:'failed',pr_number:1},{state:'failed',error:'lease expired'}]){
    const result=await providerGuideStatus(provider,{store:{published:()=>null,providerJob:()=>job},findGuide:async()=>null});
    assert.equal(result.status,'failed');assert.equal(result.retryAllowed,false);
  }
});
