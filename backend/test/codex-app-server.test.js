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

test('wake reconciliation delivers a completed turn when its live notification was missed',async()=>{
  const client=new CodexAppServer();
  client.readThread=async()=>({turns:[{id:'turn',status:'inProgress'}]});
  const waiting=client.waitForTurn('thread','turn',1000);
  await new Promise(resolve=>setImmediate(resolve));
  client.readThread=async()=>({turns:[{id:'turn',status:'completed'}]});
  assert.equal(await client.recheckTurn('thread','turn'),'completed');
  assert.equal(await waiting,'completed');
});
