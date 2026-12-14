import test from 'node:test';
import assert from 'node:assert/strict';
import { CodexAppServer } from '../src/codex-app-server.js';

test('an empty rollout immediately after turn start does not stop the live turn', async () => {
  const client = new CodexAppServer({ logger: { warn() {} } });
  client.readThread = async () => { throw new Error('rollout is empty'); };
  let settled = false;
  const waiting = client.waitForTurn('thread', 'turn', 1000).then(status => { settled = true; return status; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false);
  client.events.emit('notification', { method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } } });
  assert.equal(await waiting, 'completed');
  assert.equal(client.events.listenerCount('disconnected'), 0);
});

test('a lost app-server connection rejects the turn wait', async () => {
  const client = new CodexAppServer();
  client.readThread = async () => ({ turns: [] });
  const waiting = client.waitForTurn('thread', 'turn', 1000);
  client.events.emit('disconnected', new Error('connection closed'));
  await assert.rejects(waiting, /connection closed/);
  assert.equal(client.events.listenerCount('notification'), 0);
});

test('a turn completed before the waiter attaches uses the cached result', async () => {
  const client = new CodexAppServer();
  client.completedTurns.set('thread:turn', 'completed');
  client.readThread = async () => { throw new Error('must not depend on history'); };
  assert.equal(await client.waitForTurn('thread', 'turn', 1000), 'completed');
});

test('permission-profile mismatch keeps the created ephemeral thread ID for cleanup', async () => {
  const client = new CodexAppServer();
  client.getRuntimeVersion = async () => 'codex-cli 0.169.0';
  client.request = async method => {
    assert.equal(method, 'thread/start');
    return { result: { activePermissionProfile: { id: 'workspace-write' }, thread: { id: 'ephemeral-thread' } } };
  };
  await assert.rejects(client.startThread({
    cwd: '/tmp/guide', developerInstructions: 'read only', permissions: 'guide-evaluator-read-only', ephemeral: true,
  }), error => {
    assert.equal(error.threadId, 'ephemeral-thread');
    assert.equal(error.ephemeral, true);
    assert.match(error.message, /did not confirm the requested permission profile/);
    assert.match(error.message, /active profile: workspace-write/);
    return true;
  });
});

test('wake reconciliation delivers a completed turn when its live notification was missed',async()=>{
  const client=new CodexAppServer();
  client.readThread=async()=>({turns:[{id:'turn',status:'inProgress'}]});
  const waiting=client.waitForTurn('thread','turn',1000);
  await new Promise(resolve=>setImmediate(resolve));
  client.readThread=async()=>({turns:[{id:'turn',status:'completed'}]});
  assert.equal(await client.recheckTurn('thread','turn'),'completed');
  assert.equal(await waiting,'completed');
});

test('ephemeral evaluator cleanup paginates loaded threads and waits after an uncertain unsubscribe', async () => {
  const client = new CodexAppServer();
  let listCalls = 0;
  let unsubscribed = false;
  client.request = async (method, params) => {
    if (method === 'thread/unsubscribe') {
      unsubscribed = true;
      return { error: { message: 'thread was already unsubscribed' } };
    }
    assert.equal(method, 'thread/loaded/list');
    listCalls++;
    assert.equal(params.limit, 100);
    if (listCalls === 1) return { result: { data: ['other-thread'], nextCursor: 'page-2' } };
    if (listCalls === 2) return { result: { data: ['evaluator-thread'], nextCursor: null } };
    if (listCalls === 3) return { result: { data: ['other-thread'], nextCursor: 'page-2' } };
    if (listCalls === 4) return { result: { data: ['evaluator-thread'], nextCursor: null } };
    if (listCalls === 5) return { result: { data: ['other-thread'], nextCursor: 'page-2' } };
    return { result: { data: [], nextCursor: null } };
  };

  const result = await client.unloadEphemeralThread('evaluator-thread', { timeoutMs: 1000 });
  assert.equal(unsubscribed, true);
  assert.deepEqual(result, { unloaded: true, alreadyUnloaded: false });
  assert.equal(listCalls, 6);
});

test('ephemeral evaluator cleanup reports a bounded timeout if the thread remains loaded', async () => {
  const client = new CodexAppServer();
  client.request = async method => method === 'thread/unsubscribe'
    ? { error: { message: 'thread was already unsubscribed' } }
    : { result: { data: ['evaluator-thread'], nextCursor: null } };

  await assert.rejects(client.unloadEphemeralThread('evaluator-thread', { timeoutMs: 20 }), error => {
    assert.equal(error.code, 'EPHEMERAL_THREAD_UNLOAD_TIMEOUT');
    assert.match(error.message, /already unsubscribed/);
    return true;
  });
});
