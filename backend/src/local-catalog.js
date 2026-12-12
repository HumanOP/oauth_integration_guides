import { readFile } from 'node:fs/promises';
import { config } from './config.js';

const authCapabilityCache = new Map();
const maxCatalogCapabilityAgeMs = 24 * 60 * 60 * 1000;

// Request submissions already contain the stable toolkit ID selected from the
// frontend catalog. Use the checked-in snapshot here instead of requiring a
// live Composio lookup for every submission.
export async function findCatalogProvider(input, settings=config) {
  let catalog;
  try { catalog=JSON.parse(await readFile(settings.catalogPath,'utf8')); }
  catch(error) { if(error.code==='ENOENT') return null; throw Error('Local toolkit catalog is unavailable'); }
  if(!Array.isArray(catalog.toolkits)) throw Error('Local toolkit catalog is invalid');
  const entry=catalog.toolkits.find(item=>item?.id===input||item?.slug===input);
  if(!entry) return null;
  if(typeof entry.id!=='string'||typeof entry.slug!=='string'||typeof entry.name!=='string') throw Error('Local toolkit catalog entry is invalid');
  return {
    id:entry.id,
    slug:entry.slug,
    name:entry.name,
    ...(catalog.updatedAt != null ? { catalogUpdatedAt: catalog.updatedAt } : {}),
    ...(Array.isArray(entry.authSchemes) ? { authSchemes: entry.authSchemes } : {}),
    ...(Array.isArray(entry.composioManagedAuthSchemes) ? { composioManagedAuthSchemes: entry.composioManagedAuthSchemes } : {}),
    ...(typeof entry.noAuth === 'boolean' ? { noAuth: entry.noAuth } : {}),
  };
}

export async function getToolkitAuthCapabilities(input, settings=config, fetcher=fetch) {
  let provider;
  try { provider = await findCatalogProvider(input, settings); }
  catch {
    throw Object.assign(new Error(`The local toolkit catalog is unavailable for toolkit ${input}.`), {
      code: 'AUTH_CAPABILITIES_UNAVAILABLE', stage: 'auth-route-completeness', correctable: false,
    });
  }
  if (!provider) throw Object.assign(new Error(`Authentication metadata is unavailable for toolkit ${input}.`), {
    code: 'AUTH_CAPABILITIES_UNAVAILABLE', stage: 'auth-route-completeness', correctable: false,
  });
  const cacheKey = `${settings.composioBase}:${provider.id}`;
  const cached = authCapabilityCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  const catalogTimestamp = Date.parse(provider.catalogUpdatedAt || '');
  const catalogAge = Date.now() - catalogTimestamp;
  const catalogFresh = Number.isFinite(catalogTimestamp) && catalogAge >= 0 && catalogAge <= maxCatalogCapabilityAgeMs;
  if (Array.isArray(provider.authSchemes) && Array.isArray(provider.composioManagedAuthSchemes) && catalogFresh) {
    return {
      providerId: provider.id,
      authSchemes: provider.authSchemes,
      composioManagedAuthSchemes: provider.composioManagedAuthSchemes,
      noAuth: provider.noAuth === true,
      capabilitySource: 'local-catalog',
      capabilityFetchedAt: provider.catalogUpdatedAt,
      catalogUpdatedAt: provider.catalogUpdatedAt,
    };
  }
  if (!settings.composioKey) {
    const hasCatalogCapabilities = Array.isArray(provider.authSchemes) && Array.isArray(provider.composioManagedAuthSchemes);
    throw Object.assign(new Error(hasCatalogCapabilities
      ? `Authentication metadata for toolkit ${provider.id} is stale. Sync the toolkit catalog or restore Composio API access before publishing a hot guide.`
      : `Authentication metadata for toolkit ${provider.id} is missing from the local catalog. Sync the catalog or configure Composio API access before publishing a hot guide.`), {
      code: hasCatalogCapabilities ? 'AUTH_CAPABILITIES_STALE' : 'AUTH_CAPABILITIES_UNAVAILABLE',
      stage: 'auth-route-completeness', correctable: false,
    });
  }

  let response;
  try {
    const url = new URL(`/api/v3.1/toolkits/${encodeURIComponent(provider.id)}`, settings.composioBase);
    response = await fetcher(url, { headers: { 'x-api-key': settings.composioKey }, signal: AbortSignal.timeout(15000) });
  } catch {
    throw Object.assign(new Error(`Could not retrieve authentication metadata for toolkit ${provider.id}.`), {
      code: 'AUTH_CAPABILITIES_UNAVAILABLE', stage: 'auth-route-completeness', correctable: false,
    });
  }
  if (!response.ok) throw Object.assign(new Error(
    `Composio returned ${response.status} while retrieving authentication metadata for toolkit ${provider.id}.`,
  ), { code: 'AUTH_CAPABILITIES_UNAVAILABLE', stage: 'auth-route-completeness', correctable: false });
  let body;
  try { body = await response.json(); }
  catch { throw Object.assign(new Error(`Composio returned invalid authentication metadata for toolkit ${provider.id}.`), {
    code: 'AUTH_CAPABILITIES_UNAVAILABLE', stage: 'auth-route-completeness', correctable: false,
  }); }
  const data = body?.data && typeof body.data === 'object' ? body.data : body;
  const authSchemes = data?.auth_schemes;
  const composioManagedAuthSchemes = data?.composio_managed_auth_schemes;
  if (data?.slug !== provider.id || !Array.isArray(authSchemes) || !authSchemes.every(value => typeof value === 'string') ||
      !Array.isArray(composioManagedAuthSchemes) || !composioManagedAuthSchemes.every(value => typeof value === 'string')) {
    throw Object.assign(new Error(`Composio authentication metadata is incomplete for toolkit ${provider.id}.`), {
      code: 'AUTH_CAPABILITIES_UNAVAILABLE', stage: 'auth-route-completeness', correctable: false,
    });
  }
  const value = {
    providerId: provider.id,
    authSchemes: [...new Set(authSchemes.map(value => value.toLowerCase()))].sort(),
    composioManagedAuthSchemes: [...new Set(composioManagedAuthSchemes.map(value => value.toLowerCase()))].sort(),
    noAuth: data.no_auth === true,
    capabilitySource: 'composio-api',
    capabilityFetchedAt: new Date().toISOString(),
    catalogUpdatedAt: provider.catalogUpdatedAt,
  };
  authCapabilityCache.set(cacheKey, { value, expiresAt: Date.now() + 15 * 60_000 });
  return value;
}
