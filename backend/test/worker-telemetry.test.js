import test from 'node:test';
import assert from 'node:assert/strict';
import { guideTelemetry } from '../src/worker-telemetry.js';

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

  assert.deepEqual(warnings,['Provider and Composio research · browser_navigate · profile_busy · 1s']);
  assert.match(debug[0],/browser_navigate · slow/);
  assert.equal(info.length,4);
  assert.equal(info[0],'Provider and Composio research · Started');
  assert.equal(info[1],'Provider and Composio research · Context compacted · 2s');
  assert.match(info[2],/47 tool calls succeeded · 4 failed · 1 slow · repeated: browser_navigate:profile_busy ×4/);
  assert.equal(info[3],'Capture · 1 succeeded · 0 failed');
  const [summary]=telemetry.lines(false).trim().split('\n').map(JSON.parse);
  assert.equal(summary.failed,4);
  assert.equal(summary.successful,47);
  assert.equal(summary.slow,1);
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
  assert.match(messages.at(-1).message, /Worker active · Waiting for the first Codex update · 10s/);
  for (let i = 0; i < 12; i++) t.mock.timers.tick(10_000);
  assert.equal(messages.filter(({ level, message }) => level === 'warn' && message.includes('No Codex updates')).length, 1);
  telemetry.observe({ method: 'item/completed', params: {
    item: { id: 'lookup', type: 'mcpToolCall', tool: 'browser_navigate', status: 'failed', error: { message: 'ENOTFOUND private-host' } },
  } });
  telemetry.observe({ method: 'item/started', params: { item: { id: 'next', type: 'commandExecution' } } });
  t.mock.timers.tick(10_000);
  assert.match(messages.at(-1).message, /Last Codex update 10s ago · Running a local command · started 10s ago/);
  assert.match(messages.at(-1).message, /Last network error: dns_error · 10s ago/);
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
  assert.deepEqual(warnings,['capture_step · target_missing','browser_fill_form · timeout · 5s']);
  const debugLog=telemetry.lines(true);
  assert.match(debugLog,/"key":"browser_fill_form:timeout","count":1/);
  assert.match(debugLog,/"firstDurationMs":5025/);
  assert.doesNotMatch(debugLog,/private-selector|private field/);
});
