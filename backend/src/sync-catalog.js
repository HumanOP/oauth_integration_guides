import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { config, repo } from './config.js';

const slugPattern = /^_?[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
export async function fetchCatalog(cfg, fetcher = fetch) {
  if (!cfg.composioKey) throw new Error('COMPOSIO_API_KEY is not configured');
  const toolkits = new Map(); const cursors = new Set(); let cursor;
  do {
    const url = new URL('/api/v3.1/toolkits', cfg.composioBase);
    url.searchParams.set('limit', '1000'); url.searchParams.set('type', 'native');
    if (cursor) url.searchParams.set('cursor', cursor);
    const response = await fetcher(url, { headers: { 'x-api-key': cfg.composioKey }, signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error(`Composio catalog returned ${response.status}`);
    const data = await response.json();
    if (!Array.isArray(data.items) || (data.next_cursor != null && typeof data.next_cursor !== 'string')) throw new Error('Invalid Composio catalog response');
    for (const item of data.items) {
      if (!slugPattern.test(item.slug) || typeof item.name !== 'string' || !item.name.trim()) throw new Error('Invalid toolkit in Composio catalog');
      if (toolkits.has(item.slug)) throw new Error(`Duplicate toolkit ID: ${item.slug}`);
      let domain = null;
      if (item.meta?.app_url) { try { const url = new URL(item.meta.app_url); if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) domain = url.hostname.toLowerCase().replace(/^www\./, ''); } catch { /* Domain is optional. */ } }
      const authSchemes = Array.isArray(item.auth_schemes) && item.auth_schemes.every(value => typeof value === 'string')
        ? [...new Set(item.auth_schemes.map(value => value.toLowerCase()))].sort()
        : null;
      const composioManagedAuthSchemes = Array.isArray(item.composio_managed_auth_schemes) && item.composio_managed_auth_schemes.every(value => typeof value === 'string')
        ? [...new Set(item.composio_managed_auth_schemes.map(value => value.toLowerCase()))].sort()
        : null;
      toolkits.set(item.slug, {
        id: item.slug,
        slug: item.slug.replace(/^_/, '').replaceAll('_', '-'),
        name: item.name.trim(),
        domains: domain ? [domain] : [],
        ...(authSchemes ? { authSchemes } : {}),
        ...(composioManagedAuthSchemes ? { composioManagedAuthSchemes } : {}),
        ...(typeof item.no_auth === 'boolean' ? { noAuth: item.no_auth } : {}),
      });
    }
    cursor = data.next_cursor || null;
    if (cursor && cursors.has(cursor)) throw new Error('Composio catalog repeated a pagination cursor');
    if (cursor) cursors.add(cursor);
  } while (cursor);
  if (!toolkits.size) throw new Error('Composio returned an empty catalog; retaining previous catalog');
  return { version: 1, updatedAt: new Date().toISOString(), toolkits: [...toolkits.values()].sort((a,b) => a.id.localeCompare(b.id)) };
}
export async function syncCatalog(cfg = config, options = {}) {
  const destination = options.destination || process.env.GUIDE_CATALOG_PATH || path.join(repo, 'frontend/src/assets/data/toolkits.json');
  const catalog = await fetchCatalog(cfg, options.fetcher);
  await mkdir(path.dirname(destination), { recursive: true });
  const temp = `${destination}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try { await writeFile(temp, JSON.stringify(catalog) + '\n', { mode: 0o644 }); await rename(temp, destination); }
  finally { await rm(temp, { force: true }); }
  return catalog;
}
async function main() {
  const watch = process.argv.includes('--watch');
  const interval = Number(process.env.GUIDE_CATALOG_INTERVAL_MS || 3600000);
  if (watch && (!Number.isFinite(interval) || interval < 60000)) throw new Error('GUIDE_CATALOG_INTERVAL_MS must be at least 60000');
  do {
    try { const catalog = await syncCatalog(); console.log(`Synced ${catalog.toolkits.length} toolkits at ${catalog.updatedAt}`); }
    catch (error) { console.error(`Catalog sync failed: ${error.message}`); if (!watch) process.exitCode = 1; }
    if (watch) await new Promise(resolve => setTimeout(resolve, interval));
  } while (watch);
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main().catch(error => { console.error(error.message); process.exitCode = 1; });
