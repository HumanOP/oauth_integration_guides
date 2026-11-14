import net from 'node:net';
const safeSlug = /^_?[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
export function inputValue(input) {
  if (typeof input !== 'string' || !input.trim() || input.length > 500) throw Error('Enter a provider name or URL');
  const value=input.trim();
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(value) || /^[\w-]+(?:\.[\w-]+)+(?:[/:?#]|$)/.test(value)) {
    let url; try {url=new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(value)?value:`https://${value}`);} catch {throw Error('Invalid URL');}
    if (!['http:','https:'].includes(url.protocol) || url.username || url.password || url.port || net.isIP(url.hostname) || !url.hostname.includes('.') || /(^|\.)(localhost|local|internal)$/.test(url.hostname)) throw Error('Invalid provider URL');
    return {host:url.hostname.toLowerCase().replace(/^www\./,''), query:url.hostname.split('.').filter(x=>!['www','docs','developer','developers','api','app','com','io','co','dev'].includes(x)).join(' ')};
  }
  if (/[:/\\]/.test(value)) throw Error('Invalid provider name');
  return {query:value};
}
export async function resolveProvider(input, cfg, fetcher=fetch) {
  const parsed=inputValue(input); if (!cfg.composioKey) throw Error('COMPOSIO_API_KEY is not configured');
  const url=new URL('/api/v3.1/toolkits',cfg.composioBase); url.searchParams.set('search',parsed.query); url.searchParams.set('limit','100'); url.searchParams.set('type','native');
  const response=await fetcher(url,{headers:{'x-api-key':cfg.composioKey},signal:AbortSignal.timeout(15000)}); if(!response.ok) throw Error(`Composio catalog returned ${response.status}`);
  const data=await response.json(); if(!Array.isArray(data.items)) throw Error('Invalid Composio catalog response');
  let candidates=data.items.filter(p=>safeSlug.test(p.slug) && typeof p.name==='string').map(p=>({id:p.slug,slug:p.slug.replace(/^_/,'').replaceAll('_','-'),name:p.name,host: (()=>{try{return new URL(p.meta?.app_url).hostname.replace(/^www\./,'').toLowerCase()}catch{return null}})()}));
  if(parsed.host) candidates=candidates.filter(p=>p.host && (parsed.host===p.host || parsed.host.endsWith('.'+p.host)));
  else {const norm=s=>s.toLowerCase().replace(/[^a-z0-9]/g,''); const exact=candidates.filter(p=>norm(p.name)===norm(parsed.query)||norm(p.id)===norm(parsed.query)); if(exact.length) candidates=exact; else candidates=candidates.filter(p=>norm(p.name).startsWith(norm(parsed.query))||norm(p.id).startsWith(norm(parsed.query)));}
  candidates=candidates.map(({host,...p})=>p); if (!candidates.length) return {status:'unsupported'}; if(candidates.length>1) return {status:'ambiguous',candidates}; return {status:'resolved',provider:candidates[0]};
}
