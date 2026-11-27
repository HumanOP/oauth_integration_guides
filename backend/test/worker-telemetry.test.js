import test from 'node:test';
import assert from 'node:assert/strict';
import { guideTelemetry } from '../src/worker-telemetry.js';
import { guideLog } from '../src/logger.js';

test('guide telemetry uses readable phases, aggregates repeats, and bounds private debug output',()=>{
  const warnings=[], info=[], debug=[];
  let time=1000;
  const lines={warn:warnings,info,debug};
  const telemetry=guideTelemetry({report:(level,phase,message)=>lines[level].push(`${phase} · ${message}`),now:()=>time});
  telemetry.start('authoring');
  const item=(event,fields)=>telemetry.observe({method:`item/${event}`,params:{item:fields}});
  const tool={id:'tool',type:'mcpToolCall',tool:'browser_navigate',arguments:{input:'private-source-value'}};
  for(let i=0;i<4;i++) {
    item('started',tool);
    time+=500;
    item('completed',{...tool,status:'failed',error:{message:'Browser is already in use for private-profile-path'}});
  }
  item('completed',{...tool,status:'completed',durationMs:5032});
  for(let i=0;i<45;i++) item('completed',{...tool,status:'completed',durationMs:20});
  item('completed',{...tool,tool:'capture_step',status:'completed',durationMs:240});
  telemetry.observe({method:'thread/tokenUsage/updated',params:{tokenUsage:{total:{totalTokens:14000},last:{totalTokens:500}}}});
  item('started',{id:'compact',type:'contextCompaction'});
  time+=1500;
  item('completed',{id:'compact',type:'contextCompaction'});
  telemetry.finish();

  assert.deepEqual(warnings,['Provider and Composio research · Browser profile is busy · browser_navigate']);
  assert.match(debug[0],/Slow tool call · browser_navigate/);
  assert.equal(info.length,3);
  assert.equal(info[0],'Provider and Composio research · Started');
  assert.equal(info[1],'Provider and Composio research · Context compacted · 2s');
  assert.match(info[2],/Ended after .* · 4 tool failures · 1\/1 screenshots captured/);
  const [summary]=telemetry.lines(false).trim().split('\n').map(JSON.parse);
  assert.equal(summary.failed,4);
  assert.equal(summary.successful,47);
  assert.equal(summary.slow,1);
  assert.equal(summary.captures,1);
  assert.equal(summary.captureFailures,0);
  assert.deepEqual(summary.exceptions.map(({key,count})=>({key,count})),[{key:'browser_navigate:profile_busy',count:4},{key:'browser_navigate:slow',count:1}]);
  assert.deepEqual(summary.tokens,{total:14000,last:500});
  assert.equal(telemetry.lines(false).trim().split('\n').length,1);
  assert.equal(telemetry.lines(true).trim().split('\n').length,41);
  assert.match(telemetry.lines(false),/"phase":"Provider and Composio research"/);
  assert.doesNotMatch([telemetry.lines(true), ...warnings, ...info].join('\n'),/private-source-value|private-profile-path/);
});

test('active phases report status every ten seconds and stop reporting after finish', t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 0 });
  const messages = [];
  const telemetry = guideTelemetry({ report: (level, phase, message) => messages.push({ level, phase, message }) });
  telemetry.start('authoring');
  t.mock.timers.tick(9_999);
  assert.equal(messages.length, 1);
  t.mock.timers.tick(1);
  assert.deepEqual(messages.at(-1), { level: 'status', phase: 'Provider and Composio research', message: 'Waiting for Codex to respond · 10s in phase' });
  for (let i = 0; i < 12; i++) t.mock.timers.tick(10_000);
  assert.equal(messages.filter(({ level, message }) => level === 'warn' && message.includes('No Codex updates')).length, 1);
  telemetry.observe({ method: 'item/completed', params: {
    item: { id: 'lookup', type: 'mcpToolCall', tool: 'browser_navigate', status: 'failed', error: { message: 'ENOTFOUND private-host' } },
  } });
  telemetry.observe({ method: 'item/started', params: { item: { id: 'next', type: 'commandExecution' } } });
  t.mock.timers.tick(10_000);
  assert.match(messages.at(-1).message, /Running a local command · 10s/);
  assert.equal(messages.filter(({message})=>message==='Codex updates resumed').length,1);
  assert.ok(messages.some(({message})=>message==='DNS lookup failed · browser_navigate'));
  assert.doesNotMatch(JSON.stringify(messages), /private-host/);

  telemetry.start('repair-1');
  const afterSwitch = messages.length;
  t.mock.timers.tick(10_000);
  assert.equal(messages.length, afterSwitch + 1);
  assert.equal(messages.at(-1).phase, 'Candidate review repair 1');
  telemetry.finish();
  const afterFinish = messages.length;
  t.mock.timers.tick(30_000);
  assert.equal(messages.length, afterFinish);
});

test('capture diagnostics preserve a safe reason after recent events roll over',()=>{
  const warnings=[];
  const telemetry=guideTelemetry({report:(level,phase,message)=>{if(level==='warn')warnings.push(message);}});
  telemetry.start('authoring');
  const complete=(tool,fields)=>telemetry.observe({method:'item/completed',params:{item:{type:'mcpToolCall',tool,...fields}}});
  complete('capture_step',{status:'failed',error:{message:'Target selector must match exactly one element; found 0: #private-selector'}});
  complete('browser_fill_form',{status:'failed',durationMs:5025,error:{message:'Timed out filling a private field'}});
  for(let i=0;i<45;i++) complete('browser_snapshot',{status:'completed'});
  telemetry.finish();
  assert.deepEqual(warnings,['Expected control was not found · capture_step','Tool timed out · browser_fill_form · 5s']);
  const debugLog=telemetry.lines(true);
  assert.match(debugLog,/"key":"browser_fill_form:timeout","count":1/);
  assert.match(debugLog,/"firstDurationMs":5025/);
  assert.doesNotMatch(debugLog,/private-selector|private field/);
});

test('live terminal replaces status in place and redirected output throttles routine status',()=>{
  const writes=[], lines=[];
  const sink={info:line=>lines.push(line),warn:line=>lines.push(line)};
  const job={slug:'example',id:'job'};
  const stream={isTTY:true,columns:100,write:text=>writes.push(text)};
  let at=0;
  const live=guideLog(job,sink,{stream,now:()=>at});
  live('status','Research','Waiting for Codex');
  at+=10_000;
  live('status','Research','Searching the web');
  // A separate logger clears the same status before printing a warning.
  guideLog(job,sink,{stream,now:()=>at})('warn','Research','DNS lookup failed');
  assert.deepEqual(writes,['example/job · Research · Waiting for Codex','\r\x1b[2K',
    'example/job · Research · Searching the web','\r\x1b[2K']);
  assert.equal(lines.length,1);
  const redirected=guideLog(job,sink,{stream:null,now:()=>at});
  for(let i=0;i<=6;i++){
    redirected('status','Research','Codex is active');
    at+=10_000;
  }
  assert.equal(lines.filter(line=>line.includes('Codex is active')).length,2);
  redirected('warn','Research','No Codex updates');
  assert.match(lines.at(-1),/WARN .*No Codex updates/);
  assert.doesNotMatch(lines.join('\n'),/\x1b/);
});
