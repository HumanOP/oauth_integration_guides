import path from 'node:path';
import { fileURLToPath } from 'node:url';
export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const repo = path.resolve(root, '..');
export const config = {
  db: process.env.GUIDE_DB || path.join(root, '.local', 'jobs.sqlite'),
  work: process.env.GUIDE_WORK_DIR || path.join(root, '.local', 'guide-jobs'),
  catalogPath: process.env.GUIDE_CATALOG_PATH || path.join(repo, 'frontend/src/assets/data/toolkits.json'),
  composioKey: process.env.COMPOSIO_API_KEY,
  composioBase: process.env.COMPOSIO_API_BASE || 'https://backend.composio.dev',
  publicBase: (process.env.GUIDE_PUBLIC_BASE || 'https://composio.divyanshu.site').replace(/\/$/, ''),
  appId: process.env.GITHUB_APP_ID, installationId: process.env.GITHUB_INSTALLATION_ID,
  privateKey: process.env.GITHUB_APP_PRIVATE_KEY?.replaceAll('\\n', '\n'),
  owner: process.env.GITHUB_OWNER, repository: process.env.GITHUB_REPO,
  branch: process.env.GITHUB_BASE_BRANCH || 'main',
  githubBase: process.env.GITHUB_API_BASE || 'https://api.github.com',
  jobBase: process.env.GUIDE_JOB_BASE_URL,
  codex: process.env.CODEX_BIN || 'codex',
  playwrightMcpUrl: process.env.GUIDE_PLAYWRIGHT_MCP_URL || 'http://127.0.0.1:8931/mcp',
  dualGeneration: process.env.GUIDE_DUAL_GENERATION === '1',
  hotConcurrency: boundedInteger('GUIDE_HOT_CONCURRENCY', 2, 1, 8),
  operatorToken: process.env.GUIDE_OPERATOR_TOKEN,
  leaseMs: 120000,
};

function boundedInteger(name, defaultValue, min, max) {
  const raw = process.env[name];
  if (raw === undefined) return defaultValue;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}
