import http from 'node:http';
import { config } from './config.js';
import { Store } from './store.js';
import { resolveProvider } from './catalog.js';
import { findPublishedGuide } from './local-guides.js';
import { findCatalogProvider } from './local-catalog.js';
import { publicJob } from './public-job.js';
import { providerGuideStatus } from './provider-guide.js';
import { corsHeaders } from './cors.js';
import { log } from './logger.js';
const store=new Store(config.db);
const lastLoggedJobState=new Map();
const lastLoggedStatusPoll=new Map();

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
const server=http.createServer(async(req,res)=>{const cors=corsHeaders(req.headers.origin,process.env.GUIDE_CORS_ORIGINS); const send=(status,data,headers={})=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store',...headers,...cors});res.end(JSON.stringify(data));}; try {
  if(req.method==='OPTIONS') {if(!cors['access-control-allow-origin']) return send(403,{error:'Origin not allowed'}); res.writeHead(204,cors); return res.end();}
  const url=new URL(req.url,'http://localhost');
  if(req.method==='GET'&&url.pathname==='/health') return send(200,{ok:true});
  const providerMatch=url.pathname.match(/^\/v1\/providers\/(_?[a-z0-9]+(?:[-_][a-z0-9]+)*)\/guide$/);
  if(req.method==='GET'&&providerMatch) {
    const provider=await findCatalogProvider(providerMatch[1],config);
    if(!provider) return send(404,{error:'Provider not found'});
    return send(200,await providerGuideStatus(provider,{store,findGuide:p=>findPublishedGuide(p,config)}));
  }
  if(req.method==='POST'&&url.pathname==='/v1/resolve') {const retryAfter=rateLimit(req,'resolve',60,60_000); if(retryAfter) return send(429,{error:'Too many provider lookups. Please wait before trying again.',retryAfter},{'retry-after':String(retryAfter)}); const b=await body(req); let local=null; if(typeof b.input==='string'&&/^_?[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(b.input)) local=await findCatalogProvider(b.input,config); if(local) {const guide=await findPublishedGuide(local,config)||store.published(local.id); return send(200,guide?{status:'available',provider:local,guide}:{status:'not_available',provider:local});} let result; try {result=await resolveProvider(b.input,config);} catch(e) {if(/^(Enter|Invalid)/.test(e.message)) return send(400,{error:e.message});throw e;} if(result.status==='resolved') {const guide=await findPublishedGuide(result.provider,config) || store.published(result.provider.id); return send(200,guide?{status:'available',provider:result.provider,guide}:{status:'not_available',provider:result.provider});}return send(200,result);}
  if(req.method==='POST'&&url.pathname==='/v1/requests') {
    const b=await body(req);
    if(b.retry===true||b.revision===true) return send(400,{error:'Retry and revision requests are not available through the public API'});
    const input=b.providerId;
    if(typeof input!=='string'||!/^_?[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(input)) return send(400,{error:'providerId must be a canonical toolkit slug'});
    const retryAfter=rateLimit(req,`requests:${input}`,5,60*60_000);
    if(retryAfter) return send(429,{error:'You have requested this guide several times. Please wait before trying again.',retryAfter},{'retry-after':String(retryAfter)});
    let provider=await findCatalogProvider(input,config);
    if(!provider) {
      const result=await resolveProvider(input,config);
      if(result.status!=='resolved'||result.provider.id!==input) return send(400,{error:'Unknown canonical provider'});
      provider=result.provider;
    }
    const guide=await findPublishedGuide(provider,config);
    if(guide) store.upsertPublished(guide);
    const response=store.request(provider);
    if(response.status==='retry_blocked') {
      log.warn(`[guide-api] retry blocked provider=${provider.id} reason=${response.reason}`);
      return send(409,{status:'retry_blocked',error:'We can’t start a new attempt right now. Please try again later.',job:publicJob(response.job)});
    }
    if(response.status==='retry_limited') return send(429,{...response,error:'Automatic retries for this guide are temporarily paused.',job:publicJob(response.job)},{'retry-after':String(response.retryAfter)});
    if(response.job) {
      log.info(`[guide-api] request ${response.status} provider=${provider.id} job=${response.job.id} state=${response.job.state} kind=${response.job.kind}`);
      response.job=publicJob(response.job);
    }
    return send(200,response);
  }
  const match=url.pathname.match(/^\/v1\/jobs\/([0-9a-f-]{36})$/); if(req.method==='GET'&&match) {const job=store.getJob(match[1]);if(!job){log.warn(`[guide-api] status not_found job=${match[1]}`);return send(404,{error:'Job not found'});}const response=publicJob(job),snapshot=`${job.state}:${response.progressMessage||''}`,now=Date.now();if(lastLoggedStatusPoll.get(job.id)===undefined||now-lastLoggedStatusPoll.get(job.id)>=30000){lastLoggedStatusPoll.set(job.id,now);log.info(`[guide-api] status poll received job=${job.id} provider=${job.provider_id} state=${job.state}`);if(lastLoggedStatusPoll.size>5000)lastLoggedStatusPoll.delete(lastLoggedStatusPoll.keys().next().value);}if(lastLoggedJobState.get(job.id)!==snapshot){lastLoggedJobState.set(job.id,snapshot);log.info(`[guide-api] status observed job=${job.id} provider=${job.provider_id} state=${job.state} progress=${JSON.stringify(response.progressMessage)}`);if(lastLoggedJobState.size>5000)lastLoggedJobState.delete(lastLoggedJobState.keys().next().value);}return send(200,response);}
  return send(404,{error:'Not found'});
} catch(e) {log.error(`[guide-api] request failed method=${req.method} path=${req.url.split('?')[0]}`,e); return send(e instanceof SyntaxError?400:503,{error:e instanceof SyntaxError?'Invalid JSON':'Service temporarily unavailable'});}});
server.listen(Number(process.env.PORT||3001),process.env.HOST||'127.0.0.1',()=>log.info('Guide API listening'));
