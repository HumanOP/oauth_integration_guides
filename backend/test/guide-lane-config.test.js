import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { hotThreadConfig } from '../src/worker.js';
import { captureThreadConfig } from '../src/playwright-capture-mcp.js';

test('hot disables only MCP servers that are actually configured', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'hot-codex-config-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  await writeFile(path.join(home, 'config.toml'), [
    '[mcp_servers.docs]',
    'enabled = true',
    '[mcp_servers.playwright]',
    'enabled = true',
  ].join('\n'));

  const config = await hotThreadConfig({ home });
  assert.equal(config.web_search, 'live');
  assert.equal(config['mcp_servers.docs.enabled'], true);
  assert.equal(config['mcp_servers.playwright.enabled'], false);
  assert.equal(config['mcp_servers.browser.enabled'], undefined);
  assert.equal(config['mcp_servers.node_repl.enabled'], undefined);
});

test('cold adds its guide browser without inventing a disabled Playwright server', () => {
  const config = captureThreadConfig('/tmp/cold-guide-workspace', 'http://127.0.0.1:43210/mcp');
  assert.equal(config['mcp_servers.playwright.enabled'], undefined);
  assert.equal(config['mcp_servers.guide_browser'].command, process.execPath);
  assert.deepEqual(config['mcp_servers.guide_browser'].args.slice(1), [
    '/tmp/cold-guide-workspace',
    'http://127.0.0.1:43210/mcp',
  ]);
});
