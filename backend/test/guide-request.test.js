import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeGuideRequest } from '../../frontend/src/scripts/guide-request.js';
function harness({catalog=true, api=true, result={status:'requested',job:{id:'12345678-1234-1234-1234-123456789012',state:'queued'}}}={}) {
  const elements=Object.fromEntries(['description','provider','status','guide','published-guide'].map(x=>[x,{textContent:'',hidden:false,disabled:false,addEventListener(name,fn){this.listener=fn;}}]));
  const section={dataset:{apiBase:api?'http://127.0.0.1:3001':''},querySelector(selector){const key=selector.match(/^\[data-request-(.*)\]$/)?.[1] || (selector==='[data-published-guide]'?'published-guide':'');return elements[key];}};
  const calls=[]; const location={search:'?provider=Wrong&providerId=discord',origin:'http://127.0.0.1:4321',href:'http://127.0.0.1:4321/auth/request-guide?provider=Wrong&providerId=discord'};
  const fetcher=async(url,options)=>{calls.push({url,options});if(url==='/data/toolkits.json')return {ok:catalog,json:async()=>({toolkits:[{id:'discord',name:'Discord'}]})};if(url.endsWith('/v1/requests'))return {ok:true,json:async()=>result};return {ok:true,json:async()=>({provider:{id:'discord'},state:'queued'})};};
  const history={replaceState(a,b,url){location.href=url.toString();}};
  return {elements,section,calls,location,options:{fetcher,location,history,timer(){}}};
}
test('request page uses catalog identity and submits a real shared job',async()=>{const h=harness();await initializeGuideRequest(h.section,h.options);assert.equal(h.elements.provider.textContent,'Discord');assert.equal(h.elements.guide.disabled,false);await h.elements.guide.listener();assert.equal(JSON.parse(h.calls[1].options.body).providerId,'discord');assert.match(h.location.href,/job=12345678/);assert.match(h.elements.status.textContent,/queued/);});
test('request page does not submit when provider or API is unavailable',async()=>{for(const options of [{catalog:false},{api:false}]){const h=harness(options);await initializeGuideRequest(h.section,h.options);assert.equal(h.elements.guide.hidden,true);assert.equal(h.calls.length,1);}});
test('request page reports backend failure without claiming success',async()=>{const h=harness();h.options.fetcher=async(url)=>url==='/data/toolkits.json'?{ok:true,json:async()=>({toolkits:[{id:'discord',name:'Discord'}]})}:{ok:false,status:503,json:async()=>({error:'not ready'})};await initializeGuideRequest(h.section,h.options);await h.elements.guide.listener();assert.match(h.elements.status.textContent,/couldn’t submit/);assert.equal(h.elements.guide.disabled,false);});
