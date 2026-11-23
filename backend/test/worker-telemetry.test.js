import test from 'node:test';
import assert from 'node:assert/strict';
import { guideTelemetry } from '../src/worker-telemetry.js';

test('guide telemetry logs distinct exceptions, summarizes repeats, and bounds private debug output',()=>{
  const warnings=[], info=[];
  let time=1000;
  const telemetry=guideTelemetry({jobId:'job',logger:{warn:line=>warnings.push(line),info:line=>info.push(line)},now:()=>time});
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
  telemetry.observe({method:'thread/tokenUsage/updated',params:{tokenUsage:{total:{totalTokens:14000},last:{totalTokens:500}}}});
  item('started',{id:'compact',type:'contextCompaction'});
  time+=1500;
  item('completed',{id:'compact',type:'contextCompaction'});
  telemetry.finish();

  assert.equal(warnings.length,2);
  assert.match(warnings[0],/profile_busy/);
  assert.match(warnings[1],/"outcome":"slow"/);
  assert.match(info[0],/"durationMs":1500/);
  const [summary]=telemetry.lines(false).trim().split('\n').map(JSON.parse);
  assert.equal(summary.failed,4);
  assert.equal(summary.successful,46);
  assert.equal(summary.slow,1);
  assert.deepEqual(summary.repeated,[{key:'browser_navigate:profile_busy',count:4}]);
  assert.deepEqual(summary.tokens,{total:14000,last:500});
  assert.equal(telemetry.lines(false).trim().split('\n').length,1);
  assert.equal(telemetry.lines(true).trim().split('\n').length,41);
  assert.doesNotMatch([telemetry.lines(true), ...warnings, ...info].join('\n'),/private-source-value|private-profile-path/);
});
