import test from 'node:test';
import assert from 'node:assert/strict';
import { lstat, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { browserSessionFilename, browserWasNeverUsed, createCaptureMcp, noSavedBrowserSession, playwrightClient } from '../src/playwright-capture-mcp.js';

const url = 'http://127.0.0.1:8931/mcp';
const captureFiles = step => ({ record: `.capture-tmp/records/${step}.json`, screenshot: `.capture-tmp/screenshots/${step}.png` });

function fixturePngHeader() {
  const png = Buffer.alloc(24);
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(png);
  png.writeUInt32BE(1600,16);
  png.writeUInt32BE(900,20);
  return png;
}

test('job MCP shares one upstream session across navigation, one-call capture, repair and resumed cleanup', async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'capture-mcp-'));
  let page, initCalls = 0, runtimeCalls = 0, mode = 'ok', expired = false;
  const requests = [];
  const transport = async (_url, options) => {
    const { id, method, params } = JSON.parse(options.body);
    requests.push([method, params?.name, options.headers['Mcp-Session-Id']]);
    const json = (result, headers) => Response.json({ jsonrpc:'2.0', id, result }, { headers });
    if (method === 'initialize') {
      initCalls++;
      return json({ protocolVersion:'2025-03-26' }, { 'Mcp-Session-Id':'same-guide-session' });
    }
    assert.equal(options.headers['Mcp-Session-Id'], 'same-guide-session');
    if (expired) return new Response(null, {status:404});
    if (method === 'notifications/initialized') return new Response(null, { status:202 });
    if (method === 'tools/list') return json({ tools:['browser_navigate','browser_close','browser_run_code_unsafe'].map(name => ({name})) });
    if (params.name === 'browser_navigate') {
      assert.equal(await browserWasNeverUsed(workspace), false);
      page = params.arguments.url;
      return json({content:[]});
    }
    if (params.name === 'browser_close') { assert.equal(page,'https://docs.composio.dev/docs');return json({content:[]}); }
    assert.equal(params.name,'browser_run_code_unsafe');
    runtimeCalls++;
    if (mode !== 'ok') return json({ isError: true, content:[{type:'text',text: mode === 'missing'
      ? '### Error\nTimeoutError: locator.waitFor: timeout'
      : '### Error\nError: strict mode violation: selector resolved to 2 elements'}] });
    assert.ok(page);
    const code = params.arguments.code;
    assert.ok(code.indexOf('scrollIntoViewIfNeeded') < code.indexOf('target.evaluate'));
    assert.ok(code.indexOf('target.evaluate') < code.indexOf('page.screenshot'));
    const record = {capture_contract:'screenshot-v1',viewport:{width:1600,height:900},url:page,target:null};
    const png = fixturePngHeader().toString('base64');
    const message = JSON.stringify({jsonrpc:'2.0',id,result:{content:[{type:'text',text:`### Result\n${JSON.stringify({record,png})}\n### Ran Playwright code\n...`}] }});
    return new Response(`event: message\r\ndata: ${message}\r\n\r\n`, {headers:{'Content-Type':'text/event-stream'}});
  };
  const client = () => createCaptureMcp(workspace, playwrightClient(url, workspace, transport));
  const dispatch = client();
  const call = (name, args) => dispatch({id:2,method:'tools/call',params:{name,arguments:args}});
  try {
    const {result:{tools}} = await dispatch({id:1,method:'tools/list'});
    assert.deepEqual(tools.map(tool => tool.name),['browser_navigate','browser_close','capture_step']);
    assert.equal((await call('browser_run_code_unsafe',{})).result.isError,true);
    assert.equal((await call('capture_step',{step:'../escape'})).result.isError,true);
    assert.equal(runtimeCalls,0);
    assert.equal(await browserWasNeverUsed(workspace),true);

    await call('browser_navigate',{url:'https://docs.composio.dev/docs'});
    const {result} = await call('capture_step',{step:'docs',selector:'h1'});
    const files = JSON.parse(result.content[0].text);
    assert.deepEqual(files,captureFiles('docs'));
    assert.equal(runtimeCalls,1);
    assert.equal(JSON.parse(await readFile(path.join(workspace,files.record),'utf8')).url,page);
    assert.deepEqual(await readFile(path.join(workspace,files.screenshot)),fixturePngHeader());
    assert.ok(requests.every(([method,,session])=>method==='initialize'||session==='same-guide-session'));

    for (const [kind, reason] of [['missing','CAPTURE_TARGET_UNAVAILABLE'],['ambiguous','CAPTURE_TARGET_AMBIGUOUS']]) {
      mode=kind;
      const {result:error} = await call('capture_step',{step:kind,selector:'h1'});
      assert.equal(error.isError,true);
      assert.match(error.content[0].text,new RegExp(reason));
      for(const file of Object.values(captureFiles(kind))) await assert.rejects(lstat(path.join(workspace,file)),{code:'ENOENT'});
    }

    mode='ok';
    await symlink(files.screenshot,path.join(workspace,'.capture-tmp/records/linked.json'));
    const {result:linked} = await call('capture_step',{step:'linked',selector:'h1'});
    assert.equal(linked.isError,true);
    await assert.rejects(lstat(path.join(workspace,captureFiles('linked').screenshot)),{code:'ENOENT'});

    const close = await client()({id:3,method:'tools/call',params:{name:'browser_close',arguments:{}}});
    assert.ok(!close.result.isError);
    assert.equal(initCalls,1);
    expired=true;
    const lost=await client()({id:4,method:'tools/call',params:{name:'browser_close',arguments:{}}});
    assert.equal(lost.result.isError,true);
    assert.match(lost.result.content[0].text,/HTTP 404/);
    assert.equal(initCalls,1);
  } finally { await rm(workspace,{recursive:true,force:true}); }
});

test('checkpoint fallback closes only the saved browser session and never initializes a replacement',async()=>{
  const workspace=await mkdtemp(path.join(os.tmpdir(),'capture-mcp-checkpoint-'));
  const requests=[];
  const call=playwrightClient(url,workspace,async(_url,request)=>{
    const body=JSON.parse(request.body);
    requests.push([request.headers['Mcp-Session-Id'],body.method,body.params.name]);
    return Response.json({jsonrpc:'2.0',id:body.id,result:{content:[]}});
  },{savedSessionOnly:true});
  try {
    const params={name:'browser_close',arguments:{}};
    assert.equal(await call('tools/call',params),noSavedBrowserSession);
    assert.deepEqual(requests,[]);
    await writeFile(path.join(workspace,browserSessionFilename),JSON.stringify({id:'old-session',version:'2025-03-26',endpoint:url}));
    assert.equal(await browserWasNeverUsed(workspace),false);
    assert.deepEqual(await call('tools/call',params),{content:[]});
    assert.deepEqual(requests,[['old-session','tools/call','browser_close']]);
  } finally {await rm(workspace,{recursive:true,force:true});}
});

test('capture masks sensitive elements before returning a PNG and fails when a mask is missing', async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(),'capture-redact-'));
  let matches = 1;
  let screenshots = 0;
  const mask = { count: async()=>matches, isVisible: async()=>true };
  const png = fixturePngHeader();
  const page = {
    url: ()=>'https://docs.example.org/form',
    setViewportSize: async()=>{},
    locator: selector=>{assert.equal(selector,'#private-value');return mask;},
    evaluate: async()=>({capture_contract:'screenshot-v1',viewport:{width:1600,height:900},title:'private title',
      target:{label:'private value'}}),
    screenshot: async options=>{
      screenshots++;
      assert.equal(options.mask[0],mask);
      assert.equal(options.maskColor,'#151515');
      return png;
    },
  };
  const client = createCaptureMcp(workspace, async(method,params)=>{
    if (method==='tools/list') return {tools:[{name:'browser_run_code_unsafe'}]};
    try {
      const result = await runInNewContext(params.arguments.code,{URL})(page);
      return {content:[{type:'text',text:JSON.stringify(result)}]};
    } catch(error) {return {isError:true,content:[{type:'text',text:`### Error\n${error.message}`}]};}
  });
  const capture = step=>client({id:1,method:'tools/call',params:{name:'capture_step',arguments:{step,redactSelectors:['#private-value']}}});
  try {
    assert.ok(!(await capture('safe')).result.isError);
    const record = JSON.parse(await readFile(path.join(workspace,captureFiles('safe').record),'utf8'));
    assert.equal(record.title,'');
    assert.equal(record.target.label,'Highlighted control');
    matches = 0;
    const failed = await capture('missing');
    assert.match(failed.result.content[0].text,/CAPTURE_REDACTION_UNAVAILABLE/);
    assert.equal(screenshots,1);
    await assert.rejects(lstat(path.join(workspace,captureFiles('missing').screenshot)),{code:'ENOENT'});
  } finally {await rm(workspace,{recursive:true,force:true});}
});
