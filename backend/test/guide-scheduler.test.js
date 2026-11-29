import test from 'node:test';
import assert from 'node:assert/strict';
import { createGuideScheduler } from '../src/guide-scheduler.js';

test('publication and bounded hot workers proceed while the cold worker is blocked', async () => {
  const events = [];
  const owners = new Set();
  const heldCold = Promise.withResolvers();
  const heldHot = Promise.withResolvers();
  let clock = 0;
  const scheduler = createGuideScheduler({
    store: {
      claim: () => null,
      claimPath(owner, _leaseMs, lane) {
        owners.add(owner);
        return { id: `${lane}-${owners.size}`, provider_id: 'provider', attempts: 1, created_at: 0, state: 'researching' };
      },
    },
    config: { leaseMs: 1000, hotConcurrency: 2 }, now: () => clock,
    runPath(job) {
      const lane = job.id.split('-')[0];
      events.push(lane);
      return lane === 'cold' ? heldCold.promise : heldHot.promise;
    },
    pollLegacy: () => events.push('legacy-publication'),
    pollPublication: () => events.push('publication'),
    cleanup: () => events.push('cleanup'),
  });

  scheduler.tick();
  await new Promise(setImmediate);
  assert.deepEqual(events, ['cold', 'hot', 'hot', 'legacy-publication', 'publication', 'cleanup']);
  assert.equal(owners.size, 3);
  clock = 5000;
  scheduler.tick();
  await new Promise(setImmediate);
  assert.deepEqual(events.slice(6), ['legacy-publication', 'publication']);
  heldHot.resolve();
  await new Promise(setImmediate);
  scheduler.tick();
  await new Promise(setImmediate);
  assert.deepEqual(events.slice(8), ['hot', 'hot', 'legacy-publication', 'publication']);
  assert.equal(owners.size, 5);
  heldCold.resolve();
  await scheduler.idle();
});
