import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeGuideRequest } from '../../frontend/src/scripts/guide-request.js';

const jobId='12345678-1234-1234-1234-123456789012';
function harness(initial={status:'not_requested'}) {
  let response=initial, unavailable=false;
  const calls=[], timers=[], warnings=[];
  const phases=['received','research','screenshots','checks','publish'].map(requestPhase=>({dataset:{requestPhase},hidden:false,setAttribute(){},removeAttribute(){}}));
  const progress={hidden:true,querySelectorAll:()=>phases};
  const elements=Object.fromEntries(['description','provider','status','guide','published-guide'].map(key=>[key,{textContent:'',hidden:false,disabled:false,addEventListener(_name,fn){this.listener=fn;}}]));
  const heading={dataset:{},querySelector:selector=>selector==='[data-request-provider]'?elements.provider:null};
  const ownerDocument={querySelector:selector=>selector==='[data-request-page-title]'?heading:null};
  const section={ownerDocument,dataset:{apiBase:'https://example.ngrok-free.dev'},querySelector(selector){if(selector==='[data-request-progress]')return progress;return elements[selector.match(/^\[data-request-(.*)\]$/)?.[1] || (selector==='[data-published-guide]'?'published-guide':'')];}};
  const location={search:'?providerId=discord&fresh=1',origin:'https://guides.test',href:'https://guides.test/auth/request-guide?providerId=discord&fresh=1'};
  const values=new Map([['guide-request-job:discord','old-deleted-job']]);
  const storage={getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};
  const options={location,storage,history:{replaceState(_a,_b,url){location.href=new URL(url,location.origin).href;}},timer:fn=>timers.push(fn),logger:{warn:(...args)=>warnings.push(args)},fetcher:async(url,options)=>{
    calls.push({url,options});
    if(url==='/data/toolkits.json')return {ok:true,json:async()=>({toolkits:[{id:'discord',name:'Discord'}]})};
    if(unavailable)throw Error('network');
    if(url.endsWith('/v1/requests')){response={status:'in_progress',job:{id:jobId,state:'queued'}};return {ok:true,json:async()=>({status:'requested',job:response.job})};}
    return {ok:true,json:async()=>({provider:{id:'discord'},...response})};
  }};
  return {section,heading,elements,progress,phases,location,storage,calls,timers,warnings,options,setResponse:r=>{response=r;},setUnavailable:v=>{unavailable=v;}};
}

test('a new visit checks provider status without creating a request',async()=>{
  const h=harness();await initializeGuideRequest(h.section,h.options);
  assert.equal(h.elements.guide.textContent,'Request this guide');
  assert.equal(h.elements.guide.hidden,false);assert.equal(h.progress.hidden,true);
  assert.ok(h.calls.some(c=>c.url.endsWith('/v1/providers/discord/guide')));
  assert.ok(h.calls.every(c=>!c.url.endsWith('/v1/requests')));
  assert.equal(h.storage.getItem('guide-request-job:discord'),undefined);
  await h.elements.guide.listener();
  assert.equal(h.calls.filter(c=>c.url.endsWith('/v1/requests')).length,1);
  assert.equal(h.elements.description.textContent,'The Discord guide has been requested.');
});

test('returning and new visitors discover queued and running work from the provider',async()=>{
  for(const state of ['queued','generating','reviewing','publishing']){
    const h=harness({status:'in_progress',job:{id:jobId,state}});
    await initializeGuideRequest(h.section,h.options);
    assert.equal(h.elements.provider.textContent,'Discord');
    assert.equal(h.heading.dataset.pageTitle,'Guide for Discord');
    assert.equal(h.section.ownerDocument.title,'Guide for Discord | Composio');
    assert.equal(h.elements.guide.hidden,true);assert.equal(h.progress.hidden,false);
    assert.match(h.elements.description.textContent,state==='queued'?/has been requested/:/preparing the Discord guide/);
    assert.equal(h.phases[state==='queued'?0:state==='reviewing'?2:state==='publishing'?4:1].dataset.state,'current');
    assert.ok(h.calls.every(c=>!c.url.endsWith('/v1/requests')));
    assert.equal(h.calls[1].options.headers['ngrok-skip-browser-warning'],'1');
  }
});

test('hot lane progress omits the screenshot phase and cold progress restores it',async()=>{
  const h=harness({status:'in_progress',job:{id:jobId,state:'reviewing',lane:'hot'}});
  await initializeGuideRequest(h.section,h.options);
  assert.equal(h.phases[2].hidden,true);
  assert.equal(h.phases[3].dataset.state,'current');

  h.setResponse({status:'in_progress',job:{id:jobId,state:'reviewing',lane:'cold'}});
  await h.timers.shift()();await new Promise(r=>setImmediate(r));
  assert.equal(h.phases[2].hidden,false);
});

test('published providers open their guide directly',async()=>{
  const h=harness({status:'available',guide:{url:'https://guides.test/auth/discord'}});
  await initializeGuideRequest(h.section,h.options);
  assert.equal(h.location.href,'https://guides.test/auth/discord');assert.equal(h.elements.guide.hidden,true);
});

test('a failed attempt offers a retry while blocked retries offer only status refresh',async()=>{
  for(const retryAllowed of [true,false]){
    const h=harness({status:'failed',retryAllowed,job:{id:jobId,state:'failed',error:'private worker failure'}});
    await initializeGuideRequest(h.section,h.options);
    assert.equal(h.elements.guide.textContent,retryAllowed?'Request this guide again':'Check again');
    assert.equal(h.elements.guide.disabled,false);assert.equal(h.progress.hidden,true);
    assert.doesNotMatch(h.elements.status.textContent,/private|worker/);
    if(!retryAllowed){await h.elements.guide.listener();assert.ok(h.calls.every(c=>!c.url.endsWith('/v1/requests')));}
  }
});

test('unavailable status offers Check again, never claims no request exists, and recovers quietly',async()=>{
  const h=harness();h.setUnavailable(true);await initializeGuideRequest(h.section,h.options);
  assert.equal(h.elements.description.textContent,'We can’t check this guide’s status right now.');
  assert.equal(h.elements.guide.textContent,'Check again');
  await h.elements.guide.listener();assert.equal(h.warnings.length,1);
  h.setUnavailable(false);h.setResponse({status:'in_progress',job:{id:jobId,state:'generating'}});
  await h.elements.guide.listener();assert.match(h.elements.description.textContent,/preparing/);
  assert.ok(h.calls.every(c=>!c.url.endsWith('/v1/requests')));
});

test('polls follow a fresh attempt created by another visitor',async()=>{
  const h=harness({status:'in_progress',job:{id:jobId,state:'generating'}});
  await initializeGuideRequest(h.section,h.options);
  const newer='87654321-4321-4321-4321-210987654321';
  h.setResponse({status:'in_progress',job:{id:newer,state:'queued'}});
  await h.timers.shift()();await new Promise(r=>setImmediate(r));
  assert.equal(h.storage.getItem('guide-request-job:discord'),newer);
  assert.equal(h.elements.description.textContent,'The Discord guide has been requested.');
});
