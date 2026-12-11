import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';

const provider={id:'example',slug:'example',name:'Example'};

test('dual requests deduplicate, allow same-parent lane overlap, and persist publication state',()=>{
  const store=new Store(':memory:');
  try {
    const first=store.request(provider,{dual:true});
    const again=store.request(provider,{dual:true});
    assert.equal(first.status,'requested');
    assert.equal(first.job.id,first.parent.id);
    assert.equal(again.parent.id,first.parent.id);
    assert.notEqual(again.requestId,first.requestId);

    const cold=store.claimPath('cold-worker',120_000,'cold');
    const hot=store.claimPath('hot-worker',120_000,'hot',2);
    assert.equal(cold.parent_id,first.parent.id);
    assert.equal(hot.parent_id,first.parent.id);
    assert.equal(store.claimPath('second-cold',120_000,'cold'),null);
    assert.equal(store.claim('legacy-worker',120_000),null);

    store.recordCandidate(first.parent.id,'hot','hot-worker',{edition:'text',version:'1',sha256:'hot-digest',file_manifest:{'guide.mdx':'blob-hot'}});
    assert.throws(
      () => store.recordCandidate(first.parent.id,'cold','cold-worker',{edition:'screenshots',version:'2',sha256:'cold-digest',predecessorSha:'blob-hot',mergedBaseSha:'main-sha',file_manifest:{'guide.mdx':'blob-cold'}}),
      {code:'COLD_EVALUATION_REQUIRED'},
    );
    store.recordCandidate(first.parent.id,'cold','cold-worker',{edition:'screenshots',version:'2',sha256:'cold-digest',predecessorSha:'blob-hot',mergedBaseSha:'main-sha',file_manifest:{'guide.mdx':'blob-cold'},metadata:{validation:{coldEvaluation:{overall:'pass'}}}});
    assert.deepEqual(store.candidate(first.parent.id,'cold').file_manifest,{'guide.mdx':'blob-cold'});

    const claimed=store.claimPublication(first.parent.id,'publisher',120_000,'hot');
    assert.equal(claimed.publication.state,'publishing');
    store.setPublication(first.parent.id,'publisher',{state:'confirmed',lane:'hot',edition:'text',version:'1',url:'https://example.test/auth/example',prNumber:10,predecessorSha:'old-guide-blob'});
    assert.equal(store.published(provider.id).edition,'text');
    assert.equal(store.aggregateGuide(provider.id).job.state,'awaiting_publication');
    assert.equal(store.request(provider,{dual:true}).parent.id,first.parent.id);

    store.claimPublication(first.parent.id,'publisher',120_000,'cold');
    store.setPublication(first.parent.id,'publisher',{state:'confirmed',lane:'cold',edition:'screenshots',version:'2'});
    assert.equal(store.published(provider.id).edition,'screenshots');
    assert.equal(store.getDualJob(first.parent.id).state,'published');

    assert.equal(store.seedPublished({...store.published(provider.id),url:'https://stale.example.test'}),false);
    store.upsertPublished({provider_id:provider.id,slug:'stale',title:'Stale',url:'https://stale.example.test'});
    assert.equal(store.published(provider.id).url,'https://example.test/auth/example');

    const revision=store.request({...provider,slug:'catalog-renamed'},{dual:true,revision:true});
    assert.notEqual(revision.parent.id,first.parent.id);
    assert.equal(revision.parent.kind,'revision');
    assert.equal(revision.parent.revision_of,first.parent.id);
    assert.equal(revision.parent.slug,'example');
    assert.equal(store.claimPublication(first.parent.id,'stale-publisher',120_000,'cold'),null);
  } finally {
    store.db.close();
  }
});

test('hot lease loss clears the old turn and stops after three claims',()=>{
  const store=new Store(':memory:');
  try {
    const parent=store.request(provider,{dual:true}).parent;
    let job=store.claimPath('hot-1',120_000,'hot');
    for(let attempt=1;attempt<=3;attempt++) {
      assert.equal(job.attempts,attempt);
      store.updatePath(parent.id,'hot',job.lease_owner,{thread_id:`thread-${attempt}`,active_turn_id:`turn-${attempt}`});
      store.db.prepare('UPDATE job_paths SET lease_until=? WHERE parent_id=? AND lane=\'hot\'').run(Date.now()-1,parent.id);
      job=store.claimPath(`hot-${attempt+1}`,120_000,'hot');
      if(attempt<3) assert.equal(job.thread_id,null);
    }
    assert.equal(job,null);
    const path=store.db.prepare("SELECT state,attempts,error_code,error_stage,thread_id,active_turn_id FROM job_paths WHERE parent_id=? AND lane='hot'").get(parent.id);
    assert.equal(path.state,'failed');
    assert.equal(path.attempts,3);
    assert.equal(path.error_code,'HOT_LEASE_EXPIRED');
    assert.equal(path.error_stage,'worker');
    assert.equal(path.thread_id,null);
    assert.equal(path.active_turn_id,null);
  } finally { store.db.close(); }
});

test('legacy jobs remain cold-only and are never stolen by dual lane claiming',()=>{
  const store=new Store(':memory:');
  try {
    const legacy=store.request(provider).job;
    const claimed=store.claim('legacy-worker',120_000);
    assert.equal(claimed.id,legacy.id);
    const dual=store.request(provider,{dual:true});
    assert.equal(dual.legacy,true);
    assert.equal(dual.parent,null);
    assert.equal(dual.job.id,legacy.id);
    assert.equal(store.claimPath('new-worker',120_000,'cold'),null);
  } finally {
    store.db.close();
  }
});
