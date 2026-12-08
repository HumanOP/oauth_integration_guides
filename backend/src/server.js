import http from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { config } from './config.js';
import { Store } from './store.js';
import { resolveProvider } from './catalog.js';
import { findPublishedGuide } from './local-guides.js';
import { findCatalogProvider } from './local-catalog.js';
import { providerGuideStatus, publicGuide, publicGuideJob } from './provider-guide.js';
import { operatorJob } from './operator-job.js';
import { corsHeaders } from './cors.js';
import { log } from './logger.js';
const store=new Store(config.db);
const lastLoggedJobState=new Map();
const lastLoggedStatusPoll=new Map();
const providerPattern = /^_?[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
const localGuide = provider => findPublishedGuide(provider, config);

function isOperator(req) {
  const match = req.headers.authorization?.match(/^Bearer (\S+)$/i);
  if (!config.operatorToken || !match) return false;
  const hash = value => createHash('sha256').update(value).digest();
  return timingSafeEqual(hash(match[1]), hash(config.operatorToken));
}

async function guideForResolver(provider) {
  const result = await providerGuideStatus(provider, { store, findGuide: localGuide });
  return result.status === 'available' ? result : { status: 'not_available', provider };
}

// Process-local throttles for the current single-server deployment. These protect
// Composio lookups and request creation from accidental or automated bursts.
const rateWindows = new Map();
function clientAddress(req) {
  // ngrok forwards the public client's address in X-Forwarded-For. Use the final
  // entry (the closest proxy's addition), not a caller-supplied first entry.
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    const chain = forwarded.split(',').map(value => value.trim()).filter(Boolean);
    if (chain.length) return chain.at(-1);
  }
  return req.socket.remoteAddress || 'unknown';
}
function rateLimit(req, route, max, windowMs) {
  const now = Date.now();
  const key = `${route}:${clientAddress(req)}`;
  let entry = rateWindows.get(key);
  if (!entry || now >= entry.resetAt) {
    entry = { count: 0, resetAt: now + windowMs };
    rateWindows.set(key, entry);
  }
  if (entry.count >= max) return Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
  entry.count++;
  if (rateWindows.size > 5000) {
    for (const [oldKey, oldEntry] of rateWindows) if (now >= oldEntry.resetAt) rateWindows.delete(oldKey);
  }
  return 0;
}

async function body(req) {let s=''; for await(const chunk of req) {s+=chunk;if(s.length>16384) throw Error('Request too large');} return JSON.parse(s||'{}');}
export async function handleGuideRequest(req, res) {
  const cors = corsHeaders(req.headers.origin, process.env.GUIDE_CORS_ORIGINS);
  const send = (status, data, headers = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers, ...cors });
    res.end(JSON.stringify(data));
  };
  try {
    if(req.method==='OPTIONS') {if(!cors['access-control-allow-origin']) return send(403,{error:'Origin not allowed'}); res.writeHead(204,cors); return res.end();}
    const url=new URL(req.url,'http://localhost');
    if(req.method==='GET'&&url.pathname==='/health') return send(200,{ok:true});
    const providerMatch=url.pathname.match(/^\/v1\/providers\/(_?[a-z0-9]+(?:[-_][a-z0-9]+)*)\/guide$/);
    if(req.method==='GET'&&providerMatch) {
      const input = providerMatch[1];
      const recorded = store.providerJob(input);
      const provider = await findCatalogProvider(input, config) || (recorded && {
        id: recorded.provider_id, slug: recorded.slug, name: recorded.name,
      });
      if(!provider) return send(404,{error:'Provider not found'});
      return send(200, await providerGuideStatus(provider, { store, findGuide: localGuide }));
    }
    if (req.method === 'POST' && url.pathname === '/v1/resolve') {
      const retryAfter = rateLimit(req, 'resolve', 60, 60_000);
      if (retryAfter) return send(429, { error:'Too many provider lookups. Please wait before trying again.', retryAfter }, { 'retry-after':String(retryAfter) });
      const { input } = await body(req);
      if (typeof input === 'string' && providerPattern.test(input)) {
        const local = await findCatalogProvider(input, config);
        if (local) return send(200, await guideForResolver(local));
      }
      let result;
      try { result = await resolveProvider(input, config); }
      catch (error) {
        if (/^(Enter|Invalid)/.test(error.message)) return send(400, { error: error.message });
        throw error;
      }
      return send(200, result.status === 'resolved' ? await guideForResolver(result.provider) : result);
    }
    const revision = url.pathname === '/v1/operator/guide-regenerations';
    if (req.method === 'POST' && (url.pathname === '/v1/requests' || revision)) {
      if (revision && !isOperator(req)) return send(401, { error: 'Operator authorization required.' });
      if (revision && !config.dualGeneration) return send(503, { error: 'Guide regeneration is currently disabled.' });
      const b=await body(req);
      if(b.retry===true||b.revision===true) return send(400,{error:'Use the guide request or regeneration route directly.'});
      const input=b.providerId;
      if(typeof input!=='string'||!providerPattern.test(input)) return send(400,{error:'providerId must be a canonical toolkit slug'});
      const retryAfter=rateLimit(req,`${revision ? 'regenerations' : 'requests'}:${input}`,5,60*60_000);
      if(retryAfter) return send(429,{error:'You have requested this guide several times. Please wait before trying again.',retryAfter},{'retry-after':String(retryAfter)});
      let provider=await findCatalogProvider(input,config);
      if(!provider) {
        const result=await resolveProvider(input,config);
        if(result.status!=='resolved'||result.provider.id!==input) return send(400,{error:'Unknown canonical provider'});
        provider=result.provider;
      }
      const status = await providerGuideStatus(provider, { store, findGuide: localGuide });
      const guide = status.guide;
      if (revision && guide) {
        if (guide.url !== `${config.publicBase}/auth/${guide.slug}`) {
          return send(409, { error: 'This guide is hosted outside this site.' });
        }
        provider = { ...provider, slug: guide.slug };
      }
      if (guide && !guide.version) store.seedPublished(guide);
      const response = store.request(provider, { revision, dual: config.dualGeneration });
      const job = response.job && (store.getDualJob?.(response.job.id) || response.job);
      if(response.status==='retry_blocked') {
        log.warn(`[guide-api] retry blocked provider=${provider.id} reason=${response.reason}`);
        return send(409,{status:'retry_blocked',error:'We can’t start a new attempt right now. Please try again later.',job:publicGuideJob(job)});
      }
      if (response.status === 'retry_limited') return send(429, {
        status: response.status, retryAfter: response.retryAfter,
        error: 'Automatic retries for this guide are temporarily paused.', job: publicGuideJob(job),
      }, { 'retry-after': String(response.retryAfter) });
      if (job) {
        log.info(`[guide-api] request ${response.status} provider=${provider.id} job=${job.id} state=${job.state} kind=${job.kind}`);
        return send(200, { status: response.status, requestId: response.requestId, job: publicGuideJob(job) });
      }
      return send(200, { status: response.status, ...(response.guide && { guide: publicGuide(response.guide) }) });
    }
    const operatorMatch = url.pathname.match(/^\/v1\/operator\/guide-jobs\/([0-9a-f-]{36})$/);
    if (req.method === 'GET' && operatorMatch) {
      if (!isOperator(req)) return send(401, { error: 'Operator authorization required.' });
      const id = operatorMatch[1];
      const job = store.getDualJob?.(id) || store.getJob(id);
      if (!job) return send(404, { error: 'Job not found' });
      return send(200, operatorJob(job, store.liveGuide?.(job.provider_id) || store.published(job.provider_id)));
    }
    const match = url.pathname.match(/^\/v1\/jobs\/([0-9a-f-]{36})$/);
    if (req.method === 'GET' && match) {
      const id = match[1];
      const job = store.getDualJob?.(id) || store.getJob(id);
      if (!job) {
        log.warn(`[guide-api] status not_found job=${id}`);
        return send(404, { error: 'Job not found' });
      }
      const response = publicGuideJob(job);
      const snapshot = `${response.state}:${response.progressMessage || ''}`;
      const now = Date.now();
      if (now - (lastLoggedStatusPoll.get(id) ?? -Infinity) >= 30_000) {
        lastLoggedStatusPoll.set(id, now);
        log.info(`[guide-api] status poll received job=${id} provider=${job.provider_id} state=${response.state}`);
        if (lastLoggedStatusPoll.size > 5000) lastLoggedStatusPoll.delete(lastLoggedStatusPoll.keys().next().value);
      }
      if (lastLoggedJobState.get(id) !== snapshot) {
        lastLoggedJobState.set(id, snapshot);
        log.info(`[guide-api] status observed job=${id} provider=${job.provider_id} state=${response.state} progress=${JSON.stringify(response.progressMessage)}`);
        if (lastLoggedJobState.size > 5000) lastLoggedJobState.delete(lastLoggedJobState.keys().next().value);
      }
      return send(200, response);
    }
    return send(404,{error:'Not found'});
  } catch(e) {
    const invalid = e instanceof SyntaxError;
    const code = typeof e?.code === 'string' && /^[A-Z0-9_]{1,64}$/.test(e.code) ? e.code : 'REQUEST_FAILED';
    log.error(`[guide-api] request failed method=${req.method} path=${req.url.split('?')[0]} code=${code}`);
    return send(invalid ? 400 : 503, { error: invalid ? 'Invalid JSON' : 'Service temporarily unavailable' });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = http.createServer(handleGuideRequest);
  server.listen(Number(process.env.PORT || 3001), process.env.HOST || '127.0.0.1', () => {
    const { address, port } = server.address();
    log.info(`Guide API listening host=${address} port=${port} dualGeneration=${config.dualGeneration ? 'on' : 'off'}`);
  });
}
