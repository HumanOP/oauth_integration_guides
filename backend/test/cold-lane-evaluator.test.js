import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { repo } from '../src/config.js';
import { evaluateColdLaneCandidate } from '../src/cold-lane-evaluator.js';

const evalSetPath = path.join(repo, 'packages/guide-contract/v1/cold-lane-evals.yaml');

function decision(evalSet, verdict = 'pass') {
  return {
    version: evalSet.version,
    overall: verdict,
    summary: `Fixture evaluator returned ${verdict}.`,
    checks: evalSet.questions.map((question, index) => {
      const selected = verdict !== 'pass' && index === 0;
      return {
        id: question.id,
        status: selected ? verdict : 'pass',
        disposition: selected ? (verdict === 'repair' ? 'missed' : 'unable_to_assess') : 'satisfied',
        reason: selected ? `Fixture ${verdict} reason.` : 'Reviewed the supplied candidate evidence.',
        evidence_refs: ['GUIDE MDX'],
        repair_action: selected && verdict === 'repair' ? 'Inspect and capture the missing state.' : '',
      };
    }),
  };
}

class EvaluatorAppServer {
  events = new EventEmitter();
  deletedThread = null;
  unloadedThreads = [];

  constructor(result, { unloadError } = {}) {
    this.result = result;
    this.unloadError = unloadError;
  }
  async start() {}
  async getRuntimeVersion() { return 'codex-cli 0.169.0'; }
  onNotification(handler) {
    this.events.on('notification', handler);
    return () => this.events.off('notification', handler);
  }
  async startThread(options) { this.threadOptions = options; return 'evaluator-thread'; }
  async startTurn(threadId, input, options) {
    this.threadId = threadId;
    this.input = input;
    this.turnOptions = options;
    queueMicrotask(() => this.events.emit('notification', {
      method: 'item/completed',
      params: { threadId, item: { type: 'agentMessage', text: JSON.stringify(this.result) } },
    }));
    return 'evaluator-turn';
  }
  async waitForTurn() { return 'completed'; }
  async deleteThread(threadId) { this.deletedThread = threadId; }
  async unloadEphemeralThread(threadId) {
    this.unloadedThreads.push(threadId);
    if (this.unloadError) throw this.unloadError;
    return { unloaded: true, alreadyUnloaded: false };
  }
}

async function fixture(t, verdict, options) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'cold-evaluator-'));
  const codexHome = path.join(workspace, 'codex-home');
  const guidePath = path.join(workspace, 'output/example/guide.mdx');
  await mkdir(path.dirname(guidePath), { recursive: true });
  await mkdir(codexHome);
  await writeFile(guidePath, 'A cold-lane guide draft.');
  await writeFile(path.join(codexHome, 'config.toml'), '[mcp_servers.playwright]\nenabled = true\n[mcp_servers.docs]\nenabled = true\n');
  const evalSet = YAML.parse(await readFile(evalSetPath, 'utf8'));
  const appServer = new EvaluatorAppServer(decision(evalSet, verdict), options);
  appServer.env = { CODEX_HOME: codexHome };
  const diagnostics = [];
  t.after(() => rm(workspace, { recursive: true, force: true }));
  return { workspace, codexHome, evalSet, appServer, diagnostics };
}

test('cold evaluator runs in a read-only profile and explicitly unloads its ephemeral thread', async t => {
  const { workspace, codexHome, evalSet, appServer, diagnostics } = await fixture(t, 'pass');
  const preflightFindings = [{ source: 'preflight', stage: 'screenshots', rule: 'STEP_CAPTURE_REQUIRED', target: 'customer-oauth#step-1', expected: 'Provide a live capture or sourced directions.' }];
  const result = await evaluateColdLaneCandidate({
    appServer, workspace, slug: 'example', job: { name: 'Example', provider_id: 'example', slug: 'example', kind: 'new' },
    instructions: 'shared instructions', spec: 'shared spec',
    preflightFindings,
    onDiagnostic: event => diagnostics.push(event),
  });

  assert.equal(result.overall, 'pass');
  assert.equal(result.guideSha256, createHash('sha256').update('A cold-lane guide draft.').digest('hex'));
  assert.equal(appServer.threadOptions.ephemeral, true);
  assert.equal(appServer.threadOptions.permissions, 'guide-evaluator-read-only');
  assert.equal(appServer.threadOptions.sandbox, undefined);
  assert.deepEqual(appServer.threadOptions.runtimeWorkspaceRoots, [path.resolve(workspace)]);
  assert.equal(appServer.threadOptions.config.web_search, 'disabled');
  assert.equal(appServer.threadOptions.config['mcp_servers.playwright.enabled'], false);
  assert.equal(appServer.threadOptions.config['mcp_servers.docs.enabled'], false);
  assert.equal(appServer.threadOptions.config.thread_unload_delay_secs, 1);
  assert.equal(appServer.threadOptions.config.default_permissions, 'guide-evaluator-read-only');
  assert.equal(appServer.threadOptions.config['permissions.guide-evaluator-read-only.extends'], ':read-only');
  assert.equal(appServer.threadOptions.config['permissions.guide-evaluator-read-only.filesystem.\":root\"'], 'deny');
  assert.equal(appServer.threadOptions.config['permissions.guide-evaluator-read-only.filesystem.\":minimal\"'], 'read');
  assert.equal(appServer.threadOptions.config['permissions.guide-evaluator-read-only.filesystem.\":workspace_roots\".\".\"'], 'read');
  assert.equal(appServer.threadOptions.config['permissions.guide-evaluator-read-only.network.enabled'], false);
  assert.equal(appServer.threadOptions.config['mcp_servers.browser.enabled'], undefined);
  assert.equal(appServer.threadOptions.config['mcp_servers.node_repl.enabled'], undefined);
  assert.deepEqual(appServer.turnOptions.outputSchema, evalSet.result_schema);
  assert.match(appServer.input[0].text, /EVALUATOR-ONLY GOLDEN SET/);
  assert.match(appServer.input[0].text, /Do not edit files, use browser\/search tools/);
  assert.match(appServer.input[0].text, /DEFERRED PREFLIGHT FINDINGS/);
  assert.match(appServer.input[0].text, /STEP_CAPTURE_REQUIRED/);
  assert.equal(appServer.deletedThread, null);
  assert.deepEqual(appServer.unloadedThreads, ['evaluator-thread']);
  assert.equal(diagnostics.find(event => event.type === 'cold-evaluation-result')?.overall, 'pass');
  const saved = JSON.parse(await readFile(path.join(workspace, '.cold-lane-evaluation.json'), 'utf8'));
  assert.equal(saved.overall, 'pass');
  assert.equal(saved.guideSha256, result.guideSha256);
});

test('evaluator repair decision returns grounded repair instructions to the generation loop', async t => {
  const { workspace, codexHome, appServer } = await fixture(t, 'repair');
  await assert.rejects(evaluateColdLaneCandidate({
    appServer, workspace, slug: 'example', job: { name: 'Example', provider_id: 'example', slug: 'example', kind: 'new' },
    instructions: 'shared instructions', spec: 'shared spec', codexHome,
  }), error => {
    assert.equal(error.code, 'COLD_EVALUATION_REPAIR');
    assert.equal(error.correctable, true);
    assert.equal(error.diagnostic.overall, 'repair');
    assert.equal(error.issues[0].rule, `COLD_EVAL_${error.diagnostic.checks[0].id.toUpperCase()}`);
    assert.match(error.issues[0].expected, /Inspect and capture/);
    return true;
  });
  assert.equal(appServer.deletedThread, null);
  assert.deepEqual(appServer.unloadedThreads, ['evaluator-thread']);
});

test('blocked evaluator decision cannot proceed to backend verification', async t => {
  const { workspace, codexHome, appServer } = await fixture(t, 'blocked');
  await assert.rejects(evaluateColdLaneCandidate({
    appServer, workspace, slug: 'example', job: { name: 'Example', provider_id: 'example', slug: 'example', kind: 'new' },
    instructions: 'shared instructions', spec: 'shared spec', codexHome,
  }), error => {
    assert.equal(error.code, 'COLD_EVALUATION_BLOCKED');
    assert.equal(error.correctable, false);
    assert.equal(error.diagnostic.overall, 'blocked');
    return true;
  });
  assert.equal(appServer.deletedThread, null);
  assert.deepEqual(appServer.unloadedThreads, ['evaluator-thread']);
});

test('cold evaluator blocks when ephemeral thread unload cannot be confirmed', async t => {
  const unloadError = Object.assign(new Error('The thread remained loaded.'), { code: 'EPHEMERAL_THREAD_UNLOAD_TIMEOUT' });
  const { workspace, codexHome, appServer } = await fixture(t, 'pass', { unloadError });
  await assert.rejects(evaluateColdLaneCandidate({
    appServer, workspace, slug: 'example', job: { name: 'Example', provider_id: 'example', slug: 'example', kind: 'new' },
    instructions: 'shared instructions', spec: 'shared spec', codexHome,
  }), error => {
    assert.equal(error.code, 'COLD_EVALUATOR_CLEANUP_FAILED');
    assert.equal(error.correctable, false);
    assert.equal(error.diagnostic.cleanup, 'EPHEMERAL_THREAD_UNLOAD_TIMEOUT');
    return true;
  });
  assert.deepEqual(appServer.unloadedThreads, ['evaluator-thread']);
  assert.equal(appServer.deletedThread, null);
  const saved = JSON.parse(await readFile(path.join(workspace, '.cold-lane-evaluation.json'), 'utf8'));
  assert.equal(saved.overall, 'blocked');
  assert.equal(saved.error.code, 'COLD_EVALUATOR_CLEANUP_FAILED');
});

test('cold evaluator unloads an ephemeral thread when profile confirmation fails after thread creation', async t => {
  const { workspace, codexHome, appServer } = await fixture(t, 'pass');
  appServer.startThread = async () => {
    throw Object.assign(new Error('Codex did not confirm the evaluator profile.'), {
      threadId: 'evaluator-thread', ephemeral: true,
    });
  };
  await assert.rejects(evaluateColdLaneCandidate({
    appServer, workspace, slug: 'example', job: { name: 'Example', provider_id: 'example', slug: 'example', kind: 'new' },
    instructions: 'shared instructions', spec: 'shared spec', codexHome,
  }), { code: 'COLD_EVALUATOR_FAILED' });
  assert.deepEqual(appServer.unloadedThreads, ['evaluator-thread']);
  assert.equal(appServer.deletedThread, null);
});
