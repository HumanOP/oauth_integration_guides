import { lstat, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { captureStep, captureStepTool } from '../../packages/screenshot-capture-system/capture-step.js';

export const browserSessionFilename = '.playwright-mcp-session.json';
export const browserActivityFilename = '.playwright-browser-activity';
export const noSavedBrowserSession = Symbol('no saved browser session');
const protocolVersion = '2025-03-26';
const hiddenTools = new Set(['browser_run_code', 'browser_run_code_unsafe', captureStepTool.name]);

async function readSavedSession(workspace) {
  const file = path.join(workspace, browserSessionFilename);
  try {
    const info = await lstat(file);
    if (!info.isFile()) throw Error('Invalid Playwright session file.');
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  }
}

export async function browserWasNeverUsed(workspace) {
  try {
    await lstat(path.join(workspace, browserActivityFilename));
    return false;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const saved = await readSavedSession(workspace);
  // Older sessions did not record tool dispatch separately from discovery.
  return saved === undefined || (
    saved?.tracksBrowserActivity === true && typeof saved.id === 'string' &&
    typeof saved.version === 'string' && typeof saved.endpoint === 'string'
  );
}

export function captureThreadConfig(workspace, endpoint) {
  return {
    'mcp_servers.playwright.enabled': false,
    'mcp_servers.guide_browser': {
      command: process.execPath,
      args: [fileURLToPath(import.meta.url), path.resolve(workspace), endpoint],
      default_tools_approval_mode: 'approve',
      startup_timeout_sec: 40,
      tool_timeout_sec: 45,
    },
  };
}

// A session belongs to the guide job. Persist it so a resumed cleanup turn can
// reach the same browser instead of opening a fresh one on the shared profile.
export function playwrightClient(endpoint, workspace, request = fetch, { savedSessionOnly = false } = {}) {
  const stateFile = path.join(workspace, browserSessionFilename);
  const activityFile = path.join(workspace, browserActivityFilename);
  let state;
  let activityRecorded = false;
  let nextId = 0;
  async function send(method, params, { notify = false, session = state } = {}) {
    const id = ++nextId;
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
    if (session) {
      headers['Mcp-Session-Id'] = session.id;
      headers['MCP-Protocol-Version'] = session.version;
    }
    const response = await request(endpoint, {
      method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(30_000),
      body: JSON.stringify({ jsonrpc: '2.0', method, params, ...(notify ? {} : { id }) }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw Error(`Playwright MCP returned HTTP ${response.status}.`);
    }
    if (notify) { await response.body?.cancel(); return; }
    let reply;
    if (response.headers.get('content-type')?.includes('text/event-stream')) {
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += value;
          if (buffer.length > 32 * 1024 * 1024) throw Error('Playwright MCP event exceeded the response limit.');
          let boundary;
          while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
            const event = buffer.slice(0, boundary.index);
            buffer = buffer.slice(boundary.index + boundary[0].length);
            const data = event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
            if (!data) continue;
            const message = JSON.parse(data);
            if (message.id === id) { reply = message; break; }
          }
          if (reply) break;
        }
      } finally { await reader.cancel().catch(() => {}); }
    } else reply = await response.json();
    if (!reply || reply.id !== id || reply.error) throw Error('Playwright MCP could not complete the request.');
    return { result: reply.result, sessionId: response.headers.get('mcp-session-id') };
  }

  async function connect() {
    if (state) return;
    const saved = await readSavedSession(workspace);
    if (saved !== undefined) {
      if (typeof saved?.id !== 'string' || typeof saved.version !== 'string' || saved.endpoint !== endpoint) {
        throw Error('Invalid saved Playwright session for this guide job.');
      }
      state = saved;
      return;
    }
    if (savedSessionOnly) return;
    const initial = await send('initialize', {
      protocolVersion, capabilities: {}, clientInfo: { name: 'composio-capture-adapter', version: '1.0.0' },
    });
    if (!initial.sessionId || typeof initial.result?.protocolVersion !== 'string') {
      throw Error('Playwright MCP must support an HTTP session for guide capture.');
    }
    const created = { id: initial.sessionId, version: initial.result.protocolVersion, endpoint, tracksBrowserActivity: true };
    await send('notifications/initialized', {}, { notify: true, session: created });
    await writeFile(stateFile, JSON.stringify(created), { flag: 'wx', mode: 0o600 });
    state = created;
  }

  return async (method, params) => {
    await connect();
    if (!state) return noSavedBrowserSession;
    if (method === 'tools/call' && !activityRecorded) {
      // Record before forwarding: even a failed or interrupted call may open the browser.
      await writeFile(activityFile, '', { flag: 'wx', mode: 0o600 }).catch(error => {
        if (error.code !== 'EEXIST') throw error;
      });
      activityRecorded = true;
    }
    return (await send(method, params)).result;
  };
}

export function createCaptureMcp(workspace, upstream) {
  let tools;
  async function listTools() {
    if (!tools) {
      const available = [];
      let cursor;
      do {
        const page = await upstream('tools/list', cursor ? { cursor } : {});
        available.push(...page.tools);
        cursor = page.nextCursor;
      } while (cursor);
      if (!available.some(tool => tool.name === 'browser_run_code_unsafe')) {
        throw Error('The configured Playwright MCP does not expose the capture runtime.');
      }
      tools = available.filter(tool => tool.name.startsWith('browser_') && !hiddenTools.has(tool.name));
    }
    return tools;
  }

  return async message => {
    const reply = { jsonrpc: '2.0', id: message.id };
    const { method, params = {} } = message;
    if (message.id === undefined) return;
    try {
      if (method === 'initialize') return { ...reply, result: {
        protocolVersion: ['2024-11-05','2025-03-26','2025-06-18','2025-11-25'].includes(params.protocolVersion) ? params.protocolVersion : protocolVersion,
        capabilities: { tools: {} }, serverInfo: { name: 'composio-playwright-capture', version: '1.0.0' },
      } };
      if (method === 'ping') return { ...reply, result: {} };
      if (method === 'tools/list') return { ...reply, result: { tools: [...await listTools(), captureStepTool] } };
      if (method === 'tools/call') {
        const allowed = await listTools();
        if (params.name === captureStepTool.name) {
          const receipt = await captureStep(workspace, params.arguments, (name, args) =>
            upstream('tools/call', { name, arguments: args }));
          return { ...reply, result: { content: [{ type: 'text', text: JSON.stringify(receipt) }] } };
        }
        if (!allowed.some(tool => tool.name === params.name)) throw Error('Unknown Playwright tool.');
        return { ...reply, result: await upstream(method, params) };
      }
      return { ...reply, error: { code: -32601, message: 'Method not found' } };
    } catch (error) {
      const message = String(error.message || error).slice(0, 500);
      if (method === 'tools/call') return { ...reply, result: { isError: true, content: [{ type: 'text', text: message }] } };
      return { ...reply, error: { code: -32603, message } };
    }
  };
}

async function main() {
  const [workspace, target] = process.argv.slice(2);
  if (!workspace || !target) throw Error('Guide workspace and upstream Playwright MCP URL are required.');
  const endpoint = new URL(target);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname) ||
      !['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password) {
    throw Error('Use a local Playwright MCP URL.');
  }
  const root = path.resolve(workspace);
  const dispatch = createCaptureMcp(root, playwrightClient(endpoint.href, root));
  // Serial dispatch prevents navigation from interleaving with a capture.
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    let request;
    try { request = JSON.parse(line); } catch { continue; }
    const reply = await dispatch(request);
    if (reply) process.stdout.write(JSON.stringify(reply) + '\n');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
