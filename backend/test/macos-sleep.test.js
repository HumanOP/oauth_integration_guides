import test from 'node:test';
import assert from 'node:assert/strict';
import { sleepAcrossLease } from '../src/macos-sleep.js';

const at = time => Date.parse(`2026-11-23T${time}+05:30`);
const lease = {leaseMs:120_000,leaseUntil:at('01:16:10'),observedAt:at('01:37:30')};
const powerLog = `2026-11-23 01:14:37 +0530 Sleep                Entering Sleep state due to 'Clamshell Sleep'
2026-11-23 01:29:41 +0530 DarkWake             DarkWake from Deep Idle
2026-11-23 01:30:26 +0530 Sleep                Entering Sleep state due to 'Maintenance Sleep'
2026-11-23 01:30:27 +0530 Wake Requests        Scheduled user wake
2026-11-23 01:37:22 +0530 Wake                 Wake from Deep Idle due to lid`;

test('a fresh full wake confirms lid-close sleep across lease expiry even with a maintenance wake',()=>{
  assert.deepEqual(sleepAcrossLease(powerLog,lease),{asleepAt:at('01:14:37'),wokeAt:at('01:37:22')});
});

test('an awake stall, incomplete power log and stale wake cannot renew a lease',()=>{
  assert.equal(sleepAcrossLease('',lease),null);
  assert.equal(sleepAcrossLease(powerLog.split('\n').slice(0,-1).join('\n'),lease),null);
  assert.equal(sleepAcrossLease(powerLog,{...lease,observedAt:at('01:42:30')}),null);
  assert.equal(sleepAcrossLease(powerLog,{...lease,leaseUntil:at('01:14:30')}),null);
});

test('a recent maintenance wake can renew only a lease that expired during the preceding sleep',()=>{
  const sleepAndDarkWake = powerLog.split('\n').slice(0,2).join('\n');
  assert.deepEqual(sleepAcrossLease(sleepAndDarkWake,{...lease,observedAt:at('01:29:45')}),
    {asleepAt:at('01:14:37'),wokeAt:at('01:29:41'),maintenance:true});
  assert.equal(sleepAcrossLease(sleepAndDarkWake,{...lease,observedAt:at('01:30:25')}),null);
  assert.equal(sleepAcrossLease(sleepAndDarkWake.split('\n')[1],{...lease,observedAt:at('01:29:45')}),null);
});

test('lease renewal compares the owner, exact expiry and expected state', async()=>{
  const {Store}=await import('../src/store.js');
  const store=new Store(':memory:');
  try {
    store.request({id:'example',slug:'example',name:'Example'});
    const job=store.claim('owner',120_000);
    const expired=Date.now()-1000;
    store.db.prepare('UPDATE jobs SET lease_until=? WHERE id=?').run(expired,job.id);
    assert.equal(store.renewExpiredLease(job.id,'another-owner',expired,120_000,'researching'),false);
    assert.equal(store.renewExpiredLease(job.id,'owner',expired-1,120_000,'researching'),false);
    assert.equal(store.renewExpiredLease(job.id,'owner',expired,120_000,'researching'),true);
    assert.equal(store.renewExpiredLease(job.id,'owner',expired,120_000,'researching'),false);
    store.beginCleanup(job.id,'owner',120_000);
    store.db.prepare('UPDATE jobs SET lease_until=? WHERE id=?').run(expired,job.id);
    assert.equal(store.renewExpiredLease(job.id,'owner',expired,120_000,'researching'),false);
    assert.equal(store.renewExpiredLease(job.id,'owner',expired,120_000,'cleanup_pending'),true);
  } finally {
    store.db.close();
  }
});
