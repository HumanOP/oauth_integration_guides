import { execFile as execFileCallback, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import readline from 'node:readline';
import { promisify } from 'node:util';

const CLIENT_INFO = { name: 'composio-guide-worker', title: 'Composio guide worker', version: '1.0.0' };
const GUIDE_MODEL = 'gpt-6-luna';
const GUIDE_REASONING_EFFORT = 'high';
const CLEANUP_TIMEOUT_MS = 90_000;
const INTERRUPT_TIMEOUT_MS = 30_000;
// App Server's default thread_unload_delay_secs is 60 seconds. Allow headroom
// unless the evaluator thread overrides that delay in its own config.
const EPHEMERAL_UNLOAD_TIMEOUT_MS = 90_000;
const THREAD_STATE_POLL_MS = 250;
const execFile = promisify(execFileCallback);

function asTextInput(text) {
  return [{ type: 'text', text }];
}

export class CodexAppServer {
  constructor({ executable = 'codex', cwd, env = process.env, logger = console, maxConcurrentJobs = 1 } = {}) {
    this.executable = executable;
    this.cwd = cwd;
    this.env = env;
    this.logger = logger;
    this.child = null;
    this.events = new EventEmitter();
    // Each active job observes its thread and waits for a turn. Cold cleanup can add a listener.
    this.events.setMaxListeners(Math.max(10, 2 * maxConcurrentJobs + 2));
    this.pending = new Map();
    this.completedTurns = new Map();
    this.nextRequestId = 0;
    this.ready = null;
    this.stderr = '';
    this.runtimeVersion = null;
    this.runtimeVersionPromise = null;
  }

  async start() {
    if (this.ready) return this.ready;
    this.ready = this.#start();
    try {
      await this.ready;
    } catch (error) {
      this.ready = null;
      throw error;
    }
  }

  async getRuntimeVersion() {
    if (!this.runtimeVersionPromise) {
      this.runtimeVersionPromise = execFile(this.executable, ['--version'], {
        cwd: this.cwd,
        env: this.env,
        timeout: 10_000,
        maxBuffer: 1024 * 1024,
      }).then(({ stdout = '', stderr = '' }) => {
        const match = `${stdout}\n${stderr}`.match(/\bcodex(?:-cli)?\s+(\d+\.\d+\.\d+(?:[-+][^\s]+)?)/i);
        if (!match) throw new Error('Codex executable did not report a parseable version.');
        this.runtimeVersion = `codex-cli ${match[1]}`;
        return this.runtimeVersion;
      }).catch(error => {
        this.runtimeVersionPromise = null;
        throw new Error(`Could not determine the configured Codex executable version: ${error.message}`);
      });
    }
    return this.runtimeVersionPromise;
  }

  async #start() {
    const child = spawn(this.executable, ['app-server', '--stdio'], {
      cwd: this.cwd,
      env: this.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;
    const lines = readline.createInterface({ input: child.stdout });
    lines.on('line', line => this.#receive(line));
    child.stderr.on('data', chunk => {
      this.stderr = (this.stderr + chunk.toString()).slice(-4000);
    });
    child.on('error', error => this.#failPending(error));
    child.on('close', code => {
      this.child = null;
      this.ready = null;
      const error = Object.assign(new Error(`Codex app-server exited (code ${code ?? 'unknown'}). ${this.stderr}`), { checkpointRecoverable:true });
      this.#failPending(error);
      this.events.emit('disconnected', error);
    });

    const initialized = await this.request('initialize', {
      clientInfo: CLIENT_INFO,
      capabilities: { experimentalApi: true },
    });
    if (initialized.error) throw new Error(`Codex app-server initialization failed: ${initialized.error.message}`);
    this.notify('initialized');
  }

  #receive(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      this.logger.warn?.('Codex app-server emitted a non-JSON protocol line.');
      return;
    }
    if (message.id !== undefined && this.pending.has(message.id)) {
      const pending = this.pending.get(message.id);
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      pending.resolve(message);
    }
    if (message.method === 'turn/completed') {
      this.completedTurns.set(`${message.params?.threadId}:${message.params?.turn?.id}`, message.params?.turn?.status);
      if (this.completedTurns.size > 100) this.completedTurns.delete(this.completedTurns.keys().next().value);
    }
    if (typeof message.method === 'string') this.events.emit('notification', message);
  }

  #failPending(error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  request(method, params, timeoutMs = 30_000) {
    if (!this.child || this.child.stdin.destroyed) return Promise.reject(new Error('Codex app-server is not running.'));
    const id = ++this.nextRequestId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex app-server request timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`, error => {
        if (!error) return;
        const pending = this.pending.get(id);
        if (!pending) return;
        this.pending.delete(id);
        clearTimeout(pending.timer);
        reject(error);
      });
    });
  }

  notify(method, params = {}) {
    if (!this.child || this.child.stdin.destroyed) return;
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  async startThread({ cwd, developerInstructions, sandbox = 'workspace-write', permissions, runtimeWorkspaceRoots, config, ephemeral = false }) {
    const version = permissions ? await this.getRuntimeVersion().catch(error => `unknown (${error.message})`) : null;
    const response = await this.request('thread/start', {
      cwd,
      model: GUIDE_MODEL,
      ephemeral,
      approvalPolicy: 'never',
      ...(permissions ? { permissions } : { sandbox }),
      ...(runtimeWorkspaceRoots ? { runtimeWorkspaceRoots } : {}),
      developerInstructions,
      config,
    });
    if (response.error) {
      const profileContext = permissions ? ` with permission profile "${permissions}" (Codex ${version})` : '';
      throw new Error(`Codex could not start a guide thread${profileContext}: ${response.error.message}`);
    }
    const activePermissionProfile = response.result?.activePermissionProfile
      ?? response.result?.thread?.activePermissionProfile
      ?? response.result?.thread?.settings?.activePermissionProfile;
    if (permissions && activePermissionProfile?.id !== permissions) {
      const active = activePermissionProfile?.id ?? 'not reported';
      throw Object.assign(new Error(`Codex ${version} did not confirm the requested permission profile "${permissions}"; active profile: ${active}. Evaluator turn was not started.`), {
        threadId: response.result?.thread?.id ?? null,
        ephemeral,
      });
    }
    return response.result.thread.id;
  }

  async resumeThread(threadId, cwd, config) {
    const response = await this.request('thread/resume', { threadId, cwd, excludeTurns: true, config });
    if (response.error) throw new Error(`Codex could not resume guide thread: ${response.error.message}`);
    return response.result.thread.id;
  }

  async readThread(threadId) {
    const response = await this.request('thread/read', { threadId, includeTurns: true });
    if (response.error) {
      const message = response.error.message || '';
      const threadMissing = /^(?:thread not found\b|no rollout found for thread\b)/i.test(message);
      throw Object.assign(new Error(`Codex could not read guide thread: ${message}`), {threadMissing});
    }
    return response.result.thread;
  }

  async startTurn(threadId, prompt, { outputSchema, cwd, sandboxPolicy } = {}) {
    const input = Array.isArray(prompt) ? prompt : asTextInput(prompt);
    const response = await this.request('turn/start', {
      threadId,
      model: GUIDE_MODEL,
      effort: GUIDE_REASONING_EFFORT,
      input,
      ...(outputSchema ? { outputSchema } : {}),
      ...(cwd ? { cwd } : {}),
      ...(sandboxPolicy ? { sandboxPolicy } : {}),
    });
    if (response.error) throw new Error(`Codex could not start a guide turn: ${response.error.message}`);
    return response.result.turn.id;
  }

  async steerTurn(threadId, turnId, prompt) {
    const response = await this.request('turn/steer', {
      threadId,
      expectedTurnId: turnId,
      input: asTextInput(prompt),
    });
    if (response.error) throw new Error(`Codex could not steer the active turn: ${response.error.message}`);
  }

  async interruptTurn(threadId, turnId) {
    const response = await this.request('turn/interrupt', { threadId, turnId });
    if (response.error) throw new Error(`Codex could not interrupt the active turn: ${response.error.message}`);
  }

  async recheckTurn(threadId, turnId) {
    const known = this.completedTurns.get(`${threadId}:${turnId}`);
    if (known) return known;
    const thread = await this.readThread(threadId);
    const turn = thread.turns?.find(item => item.id === turnId);
    if (!turn) throw new Error('The active Codex turn could not be found after wake.');
    if (['completed','failed','interrupted'].includes(turn.status) &&
        !this.completedTurns.has(`${threadId}:${turnId}`)) {
      this.#receive(JSON.stringify({method:'turn/completed', params:{threadId,turn:{id:turnId,status:turn.status}}}));
    }
    return turn.status;
  }

  async waitForTurn(threadId, turnId, timeoutMs) {
    const cached = this.completedTurns.get(`${threadId}:${turnId}`);
    if (cached) return cached;
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error, status) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.events.off('notification', onNotification);
        this.events.off('disconnected', onDisconnected);
        if (error) reject(error); else resolve(status);
      };
      const timer = setTimeout(() => finish(Object.assign(new Error('Timed out waiting for the Codex turn to finish.'),{checkpointRecoverable:true})), timeoutMs);
      const onNotification = message => {
        if (message.method !== 'turn/completed' || message.params?.threadId !== threadId || message.params?.turn?.id !== turnId) return;
        finish(null, message.params.turn.status);
      };
      const onDisconnected = error => finish(error);
      this.events.on('notification', onNotification);
      this.events.on('disconnected', onDisconnected);
      this.readThread(threadId).then(current => {
        const known = current.turns?.find(turn => turn.id === turnId);
        if (known && known.status !== 'inProgress') finish(null, known.status);
      }).catch(() => {
        // History may not yet be flushed after turn/start. The live completion
        // event remains authoritative; a history read failure cannot end a turn.
        this.logger.debug?.('Codex thread history is not available yet. Waiting for the live completion event.');
      });
    });
  }

  async cleanupThread({ threadId, turnId, onEvent = () => {}, onTurnId = () => {} }) {
    const cleanupPrompt = 'Stop all guide research and file work. Close the browser opened for this guide by calling the Playwright MCP tool `browser_close` now. Do not continue browsing or authoring. Do not claim the browser is closed unless that tool call succeeds. Then report that cleanup is complete.';
    let activeTurnId = turnId;
    let closeObserved = false;
    let turnCompleted = false;
    const observe = message => {
      const event = message.params || {};
      const item = event.item;
      if (message.method === 'item/completed' && item?.type === 'mcpToolCall' && item.tool === 'browser_close' && item.status === 'completed' && !item.error) closeObserved = true;
      if (message.method === 'turn/completed' && event.threadId === threadId && event.turn?.id === activeTurnId) turnCompleted = true;
      onEvent(message);
    };
    this.events.on('notification', observe);
    try {
      const threadSnapshot = await this.readThread(threadId);
      if (!activeTurnId) activeTurnId = threadSnapshot.turns?.find(turn => turn.status === 'inProgress')?.id || null;
      if (activeTurnId) {
        const active = threadSnapshot.turns?.find(turn => turn.id === activeTurnId);
        if (!active || active.status !== 'inProgress') activeTurnId = null;
      }
      if (activeTurnId) {
        try {
          await this.steerTurn(threadId, activeTurnId, cleanupPrompt);
          await this.waitForTurn(threadId, activeTurnId, CLEANUP_TIMEOUT_MS);
          turnCompleted = true;
        } catch {
          try {
            await this.interruptTurn(threadId, activeTurnId);
            await this.waitForTurn(threadId, activeTurnId, INTERRUPT_TIMEOUT_MS);
            turnCompleted = true;
          } catch (error) {
            throw new Error(`Codex turn did not stop; browser cleanup remains pending. ${error.message}`);
          }
        }
      }
      if (!closeObserved) {
        activeTurnId = await this.startTurn(threadId, cleanupPrompt);
        onTurnId(activeTurnId);
        turnCompleted = false;
        await this.waitForTurn(threadId, activeTurnId, CLEANUP_TIMEOUT_MS);
        turnCompleted = true;
      }
      if (!closeObserved || !turnCompleted) throw new Error('Codex did not confirm browser_close and complete the cleanup turn.');
      return { browserClosed: true, turnCompleted: true, activeTurnId };
    } finally {
      this.events.off('notification', observe);
    }
  }

  onNotification(handler) {
    this.events.on('notification', handler);
    return () => this.events.off('notification', handler);
  }

  async deleteThread(threadId) {
    const response = await this.request('thread/delete', { threadId });
    if (response.error) throw new Error(`Codex could not delete the completed guide thread: ${response.error.message}`);
  }

  async unloadEphemeralThread(threadId, { timeoutMs = EPHEMERAL_UNLOAD_TIMEOUT_MS } = {}) {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new RangeError('Ephemeral thread unload timeout must be positive.');
    const deadline = Date.now() + timeoutMs;
    const remainingMs = () => deadline - Date.now();
    const requestTimeout = () => {
      const remaining = remainingMs();
      if (remaining <= 0) throw Object.assign(new Error('Timed out while confirming evaluator thread unload.'), { code: 'EPHEMERAL_THREAD_UNLOAD_TIMEOUT' });
      return Math.min(10_000, remaining);
    };
    const isLoaded = async () => {
      let cursor = null;
      const seenCursors = new Set();
      do {
        const response = await this.request('thread/loaded/list', {
          limit: 100,
          ...(cursor !== null ? { cursor } : {}),
        }, requestTimeout());
        if (response.error) throw new Error(`Codex could not inspect loaded threads: ${response.error.message}`);
        const result = response.result;
        if (!Array.isArray(result?.data)) throw new Error('Codex returned an invalid loaded-thread list.');
        if (result.data.includes(threadId)) return true;
        const nextCursor = result.nextCursor ?? null;
        if (nextCursor !== null && typeof nextCursor !== 'string') throw new Error('Codex returned an invalid loaded-thread cursor.');
        if (nextCursor !== null && (seenCursors.has(nextCursor) || nextCursor === cursor)) {
          throw new Error('Codex repeated a loaded-thread cursor before completing pagination.');
        }
        if (nextCursor !== null) seenCursors.add(nextCursor);
        cursor = nextCursor;
      } while (cursor !== null);
      return false;
    };

    if (!(await isLoaded())) return { unloaded: true, alreadyUnloaded: true };

    let unsubscribeError = null;
    try {
      const response = await this.request('thread/unsubscribe', { threadId }, requestTimeout());
      if (response.error) unsubscribeError = new Error(response.error.message);
    } catch (error) {
      // A timed-out/lost response does not prove that unsubscribe failed. Keep
      // observing the server's loaded-thread state until the bounded deadline.
      unsubscribeError = error;
    }
    if (unsubscribeError && !(await isLoaded())) return { unloaded: true, alreadyUnloaded: true };

    while (remainingMs() > 0) {
      if (!(await isLoaded())) return { unloaded: true, alreadyUnloaded: false };
      const remaining = remainingMs();
      if (remaining <= 0) break;
      await new Promise(resolve => setTimeout(resolve, Math.min(THREAD_STATE_POLL_MS, remaining)));
    }
    const errorText = unsubscribeError ? ` Unsubscribe also reported: ${unsubscribeError.message}` : '';
    throw Object.assign(new Error(`Codex did not unload the unsubscribed ephemeral evaluator thread before the cleanup deadline.${errorText}`), {
      code: 'EPHEMERAL_THREAD_UNLOAD_TIMEOUT',
    });
  }

}
