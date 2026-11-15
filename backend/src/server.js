import http from 'node:http';
import { config } from './config.js';
import { Store } from './store.js';
import { resolveProvider } from './catalog.js';
import { findPublishedGuide } from './local-guides.js';
import { findCatalogProvider } from './local-catalog.js';
import { corsHeaders } from './cors.js';
const store=new Store(config.db);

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

function publicJob(job) {
  if (!job) return job;
  const execution=job.execution?JSON.parse(job.execution):null;
  // Do not return arbitrary child-process errors or filesystem paths to the public API.
  const error=job.error ? (/^Validation failed:/i.test(job.error) ? job.error.slice(0,500) : /^Codex browser unavailable:/i.test(job.error) ? 'Playwright could not use the shared browser profile because another session has it open. Close that browser session, then request a retry.' : /Codex exec failed:.*MCP server could not start/i.test(job.error) ? 'Codex could not start one of its configured MCP servers. See the local Codex event log for the server and startup error.' : /^Codex exec failed:/i.test(job.error) ? 'Codex exited unsuccessfully. See the local Codex event log for its final events and stderr.' : 'The worker stopped before completing this step. Check the local job log.') : null;
  return {id:job.id,provider:{id:job.provider_id,slug:job.slug,name:job.name},kind:job.kind,state:job.state,createdAt:job.created_at,updatedAt:job.updated_at,progress:job.progress||null,error,prUrl:job.pr_url,execution};
}
async function body(req) {let s=''; for await(const chunk of req) {s+=chunk;if(s.length>16384) throw Error('Request too large');} return JSON.parse(s||'{}');}
const server=http.createServer(async(req,res)=>{const cors=corsHeaders(req.headers.origin,process.env.GUIDE_CORS_ORIGINS); const send=(status,data,headers={})=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store',...headers,...cors});res.end(JSON.stringify(data));}; try {
  if(req.method==='OPTIONS') {if(!cors['access-control-allow-origin']) return send(403,{error:'Origin not allowed'}); res.writeHead(204,cors); return res.end();}
  const url=new URL(req.url,'http://localhost');
  if(req.method==='GET'&&url.pathname==='/health') return send(200,{ok:true});
  if(req.method==='POST'&&url.pathname==='/v1/resolve') {const retryAfter=rateLimit(req,'resolve',60,60_000); if(retryAfter) return send(429,{error:'Too many provider lookups. Please wait before trying again.',retryAfter},{'retry-after':String(retryAfter)}); const b=await body(req); let local=null; if(typeof b.input==='string'&&/^_?[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(b.input)) local=await findCatalogProvider(b.input,config); if(local) {const guide=await findPublishedGuide(local,config)||store.published(local.id); return send(200,guide?{status:'available',provider:local,guide}:{status:'not_available',provider:local});} let result; try {result=await resolveProvider(b.input,config);} catch(e) {if(/^(Enter|Invalid)/.test(e.message)) return send(400,{error:e.message});throw e;} if(result.status==='resolved') {const guide=await findPublishedGuide(result.provider,config) || store.published(result.provider.id); return send(200,guide?{status:'available',provider:result.provider,guide}:{status:'not_available',provider:result.provider});}return send(200,result);}
  if(req.method==='POST'&&url.pathname==='/v1/requests') {const retryAfter=rateLimit(req,'requests',5,60*60_000); if(retryAfter) return send(429,{error:'Too many guide requests. Please wait before trying again.',retryAfter},{'retry-after':String(retryAfter)}); const b=await body(req); if(b.retry===true||b.revision===true) return send(400,{error:'Retry and revision requests are not available through the public API'}); const input=b.providerId; if(typeof input!=='string'||!/^_?[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(input)) return send(400,{error:'providerId must be a canonical toolkit slug'}); let provider=await findCatalogProvider(input,config); if(!provider) {const result=await resolveProvider(input,config); if(result.status!=='resolved'||result.provider.id!==input) return send(400,{error:'Unknown canonical provider'}); provider=result.provider;} const guide=await findPublishedGuide(provider,config); if(guide) store.upsertPublished(guide); const response=store.request(provider); if(response.job) response.job=publicJob(response.job); if(response.status==='retry_blocked') return send(409,{...response,error:response.reason,job:publicJob(response.job)}); if(response.status==='retry_limited') return send(429,{...response,error:'Automatic retries for this guide are temporarily paused.',job:publicJob(response.job)},{'retry-after':String(response.retryAfter)}); return send(200,response);}
  const match=url.pathname.match(/^\/v1\/jobs\/([0-9a-f-]{36})$/); if(req.method==='GET'&&match) {const job=store.getJob(match[1]);return job?send(200,publicJob(job)):send(404,{error:'Job not found'});}
  return send(404,{error:'Not found'});
} catch(e) {console.error(e); return send(e instanceof SyntaxError?400:503,{error:e instanceof SyntaxError?'Invalid JSON':'Service temporarily unavailable'});}});
server.listen(Number(process.env.PORT||3001),process.env.HOST||'127.0.0.1',()=>console.log('Guide API listening'));
