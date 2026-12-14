import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, readFile, writeFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { runCodex, processJob } from '../src/worker.js';
import { candidateError, preflightCandidate, recordReviewFailure, reviewCandidate } from '../src/candidate-review.js';
import { buildScreenshotCaptures } from '../src/screenshot-capture.js';
import { browserActivityFilename } from '../src/playwright-capture-mcp.js';

const job={id:'job',name:'Example',provider_id:'example',slug:'example',kind:'new',state:'researching'};
const passingCoverage = () => ({ requiresReview: false, issues: [], counts: { captured: 0, blocked: 0 } });
const authoredDraft = `---
title: Example
order: 1
destination: internal
readTime: 1
draft: true
toc:
  - id: before-you-start
    label: Before you start
---
<p>Connect Example.</p>

<section className="guide-content-section" aria-labelledby="before-you-start">
<h2 id="before-you-start">Before you start</h2>
</section>
`;
class Session {
  events=new EventEmitter(); prompts=[]; drafts=[]; closed=false; deleted=false;
  async start(){}
  async startThread({cwd}){this.cwd=cwd;return 'same-thread';}
  onNotification(fn){this.events.on('event',fn);return()=>this.events.off('event',fn);}
  async startTurn(thread,prompt){assert.equal(thread,'same-thread');this.prompts.push(prompt);return `turn-${this.prompts.length}`;}
  async waitForTurn(){
    await writeFile(path.join(this.cwd,browserActivityFilename),'');
    await writeFile(path.join(this.cwd,'output/example/guide.mdx'),this.drafts[this.prompts.length-1] ?? authoredDraft);
    return 'completed';
  }
  async cleanupThread(){this.closed=true;return {browserClosed:true,turnCompleted:true,activeTurnId:'cleanup'};}
  async deleteThread(){assert.ok(this.closed);this.deleted=true;}
}

test('validation returns errors to the same session, restores authored MDX, then closes only after success',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'repair-'));const app=new Session();let checks=0;
 try{
  await runCodex(job,dir,{appServer:app,validateCandidate:()=>reviewCandidate(dir,'example',{
   assessCoverage:passingCoverage,
   buildCaptures:async()=>{assert.equal(app.closed,false);assert.equal(await readFile(path.join(dir,'output/example/guide.mdx'),'utf8'),authoredDraft);},
   makeWalkthrough:async output=>writeFile(path.join(output,'guide.mdx'),'generated'),
   renderCandidate:async()=>{},
   inspect:async()=>{if(checks++===0)throw candidateError('Invalid title',{file:'output/example/guide.mdx',code:'INVALID_TITLE'});return {sha256:'ok'};},
  })});
  assert.equal(app.prompts.length,2);assert.match(app.prompts[1],/INVALID_TITLE/);assert.ok(app.closed&&app.deleted);
  const report=JSON.parse((await readFile(path.join(dir,'validation-events.jsonl'),'utf8')).trim());
  assert.equal(report.stage,'validation');assert.equal(report.repairAttempts,0);assert.equal(report.file,'output/example/guide.mdx');
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('cold evaluator repair findings are sent to the main guide thread', async () => {
 const dir=await mkdtemp(path.join(tmpdir(),'repair-evaluator-'));const app=new Session();let evaluations=0;
 const evaluatorFailure=Object.assign(new Error('Cold-lane evaluation found correctable guide or exploration gaps.'),{
  correctable:true,stage:'cold-evaluation',code:'COLD_EVALUATION_REPAIR',
  diagnostic:{overall:'repair',checks:[{id:'nested_controls',status:'repair',disposition:'missed',reason:'A relevant dropdown is not shown.',repair_action:'Open and capture the permissions dropdown.',evidence_refs:['capture-manifest.json']} ]},
  issues:[{rule:'COLD_EVAL_NESTED_CONTROLS',target:'nested_controls',expected:'Open and capture the permissions dropdown.'}],
 });
 try{
  await runCodex(job,dir,{appServer:app,validateCandidate:async()=>{
   if(evaluations++===0)throw evaluatorFailure;
  }});
  assert.equal(app.prompts.length,2);
  assert.match(app.prompts[1],/Cold-lane evaluator/);
  assert.match(app.prompts[1],/COLD_EVALUATION_REPAIR/);
  assert.match(app.prompts[1],/nested_controls/);
  assert.match(app.prompts[1],/Open and capture the permissions dropdown/);
  assert.ok(app.closed&&app.deleted);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('a headed introduction must be corrected before screenshot rendering', async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'repair-intro-'));const app=new Session();let renders=0;
 app.drafts=[
  authoredDraft.replace('toc:\n','toc:\n  - id: introduction\n    label: Introduction\n')
   .replace('<p>Connect Example.</p>',`<section className="guide-content-section" aria-labelledby="introduction">
<h2 id="introduction">Introduction</h2>
<p>Connect Example.</p>
</section>`),
  authoredDraft,
 ];
 try{
  await runCodex(job,dir,{appServer:app,validateCandidate:()=>reviewCandidate(dir,'example',{
   assessCoverage:passingCoverage,
   buildCaptures:async()=>{renders++;assert.equal(app.prompts.length,2);},
   makeWalkthrough:async()=>{},
   renderCandidate:async()=>{},
   inspect:async()=>({sha256:'ok'}),
  })});
  assert.equal(renders,1);
  assert.match(app.prompts[1],/INVALID_GUIDE_INTRO/);
  assert.match(app.prompts[1],/remove any Introduction heading, section wrapper, and TOC entry/);
  assert.deepEqual(JSON.parse((await readFile(path.join(dir,'validation-events.jsonl'),'utf8')).trim()).stage,'authored-layout');
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('research coverage failures return to the same session before rendering', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'repair-coverage-'));
  const app = new Session();
  let reviews = 0;
  try {
    await runCodex(job, dir, { appServer: app, validateCandidate: () => reviewCandidate(dir, 'example', {
      buildCaptures: async () => {}, makeWalkthrough: async () => {},
      inspect: async () => ({ sha256: 'ok' }),
      assessCoverage: () => reviews++ === 0
        ? { requiresReview: true, issues: [{ code: 'EVIDENCE_CAPTURE_MISMATCH', route: 1, state: 2 }] }
        : passingCoverage(),
      renderCandidate: async () => assert.equal(app.prompts.length, 2),
    }) });
    assert.equal(app.prompts.length, 2);
    assert.match(app.prompts[1], /INCOMPLETE_RESEARCH_COVERAGE/);
    assert.match(app.prompts[1], /EVIDENCE_CAPTURE_MISMATCH/);
    assert.equal(app.closed, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('persistent output errors allow exactly two repairs; infrastructure errors allow none',async()=>{
 for(const infrastructure of [false,true]){
  const dir=await mkdtemp(path.join(tmpdir(),'repair-limit-'));const app=new Session();let checks=0;
  try{
   await assert.rejects(runCodex(job,dir,{appServer:app,validateCandidate:async()=>{
    checks++;throw Object.assign(new Error('private-source-value'),{correctable:!infrastructure,stage:'screenshots',code:infrastructure?'EIO':'INVALID_CAPTURE_JSON',file:'.capture-tmp/records/step.json',line:2,column:3});
   }}),/private-source-value/);
   assert.equal(checks,infrastructure?1:3);assert.equal(app.prompts.length,infrastructure?1:3);assert.ok(app.closed&&app.deleted);
   const logs=await readFile(path.join(dir,'validation-events.jsonl'),'utf8');assert.doesNotMatch(logs,/private-source-value/);
   assert.equal(JSON.parse(logs.trim().split('\n').at(-1)).repairAttempts,infrastructure?0:2);
  }finally{await rm(dir,{recursive:true,force:true});}
 }
});

test('worker exhausts same-session repairs without publishing and retains only failure logs for captures',async()=>{
 const work=await mkdtemp(path.join(tmpdir(),'worker-repairs-'));const app=new Session();let row={...job,lease_owner:'worker'},published=false;
 try{
  await processJob(job,{config:{work,leaseMs:120000},owner:'worker',store:{getJob(){return row;},heartbeat(){return true;},update(_id,_owner,fields){Object.assign(row,fields);}},github:{async publish(){published=true;}},
   runCodex:(value,dir,options)=>runCodex(value,dir,{...options,appServer:app}),
   evaluateColdLaneCandidate:async()=>({version:1,overall:'pass',summary:'Fixture passed.',checks:[]}),
   assessCoverage:passingCoverage,
   renderCandidate:async()=>{},buildScreenshotCaptures:async dir=>{
    await mkdir(path.join(dir,'output/example/images'),{recursive:true});await writeFile(path.join(dir,'output/example/images/failed.svg'),'capture');
    await writeFile(path.join(dir,'.capture-tmp/records/failed.json'),'private-capture-content');
   },buildWalkthrough:async()=>{},inspectCandidate:async()=>{throw candidateError('Invalid guide',{code:'INVALID_GUIDE'});}});
  assert.equal(published,false);assert.equal(row.state,'failed');assert.equal(app.prompts.length,3);assert.ok(app.closed&&app.deleted);
  const dir=path.join(work,'job');await assert.rejects(access(path.join(dir,'.capture-tmp')));await assert.rejects(access(path.join(dir,'output/example/images')));
  const logs=(await readFile(path.join(dir,'validation-events.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(logs.map(entry=>entry.repairAttempts),[0,1,2]);assert.equal(logs.at(-1).code,'INVALID_GUIDE');
 }finally{await rm(work,{recursive:true,force:true});}
});

test('preflight groups TOC and capture errors before annotation and retains inputs only within the repair window',async()=>{
 const work=await mkdtemp(path.join(tmpdir(),'capture-repair-'));let row={...job};let report;
 try{
  await processJob(job,{config:{work,leaseMs:120000},owner:'worker',store:{getJob(){return row;},update(_id,_owner,fields){Object.assign(row,fields);},heartbeat(){return true;}},github:{publish(){throw Error('must not publish');}},
   runCodex:async(_job,dir,options)=>{
    await mkdir(path.join(dir,'.capture-tmp/records'),{recursive:true});await mkdir(path.join(dir,'.capture-tmp/screenshots'),{recursive:true});
    const draft = authoredDraft.replace('    label: Before you start\n',
      '    label: Before you start\n  - id: bad-heading\n    label: Bad heading\n  - id: other-heading\n    label: Other heading\n');
    await writeFile(path.join(dir,'output/example/guide.mdx'),draft+'\n<GuideImage src="/images/article/example/step.svg" alt="Screen" walkthroughTitle="Screen" />');
    await writeFile(path.join(dir,'.capture-tmp/records/step.json'),'{\n  broken: true\n}');
    await writeFile(path.join(dir,'.capture-manifest.json'),JSON.stringify({schema_version:1,viewport:{width:1600,height:900},captures:[{record:'.capture-tmp/records/step.json',screenshot:'.capture-tmp/screenshots/step.png',output:'output/example/images/step.svg',annotation:{mode:'none'}}]}));
    try{await options.validateCandidate();}catch(error){report=error;await access(path.join(dir,'.capture-tmp/records/step.json'));throw error;}
   },buildScreenshotCaptures:async()=>assert.fail('Preflight must run before annotation.')});
  assert.equal(row.state,'failed');
  assert.equal(report.code,'CANDIDATE_PREFLIGHT_FAILED');
  assert.deepEqual(report.issues.filter(issue=>issue.rule==='TOC_TARGET_INELIGIBLE').map(issue=>issue.target), ['bad-heading','other-heading']);
  const captureIssue = report.issues.find(issue=>issue.rule==='INVALID_CAPTURE_JSON');
  assert.equal(captureIssue.target,'.capture-tmp/records/step.json');
  assert.equal(captureIssue.line,2);
  assert.equal(captureIssue.column,3);
  assert.ok(!report.issues.some(issue=>issue.rule==='EVIDENCE_HANDOFF_MISSING'), 'research-coverage findings are deferred until cold evaluation; the invalid manifest is repaired first');
  await assert.rejects(access(path.join(work,'job/.capture-tmp')));
  await assert.rejects(access(path.join(work,'job/.capture-manifest.json')));
 }finally{await rm(work,{recursive:true,force:true});}
});

test('setup plan errors retain field paths and queue route checks until the plan is repaired', async () => {
 const work=await mkdtemp(path.join(tmpdir(),'setup-plan-repair-'));
 const dir=path.join(work,'output/example');
 const guide=path.join(dir,'guide.mdx');
 try {
  await mkdir(dir,{recursive:true});
  const example=await readFile(new URL('./fixtures/example-guide.mdx',import.meta.url),'utf8');
  const brokenLayout=example.replace(/<GuideImage [^\n]+\/>\n/g,'')
    .replace('id="example-step-1"', 'id="example-step-1" variant="secondary"')
    .replace('</section>', '<a href="#absent">Missing destination</a>\n</section>');
  const invalid=brokenLayout.replace('number: "1"', 'number: 1')
    .replace('href: "#use-your-own-oauth-app"', 'href: "/bad-route"')
    .replace(/(number: "2"[^\n]+?)estimate: .*?, dependency:/, '$1dependency:');
  assert.notEqual(invalid,brokenLayout);
  const logs=[];
  await writeFile(guide,invalid);
  await assert.rejects(async()=>{
    try {
      await preflightCandidate(work,'example',invalid,{
        assessCoverage:()=>assert.fail('Coverage needs a valid plan'),
        onAuthored:()=>assert.fail('An invalid plan should not be saved as an authored checkpoint'),
      });
    } catch(error) {
      await recordReviewFailure(work,error,0,(_level,_phase,message)=>logs.push(message));
      throw error;
    }
  },error=>{
    assert.ok(error.issues.some(issue=>issue.rule==='UNRESOLVED_ANCHOR'));
    assert.ok(!error.issues.some(issue=>['TOC_STAGE_INELIGIBLE','TOC_TARGET_INELIGIBLE','STEP_ROUTE_VARIANT'].includes(issue.rule)));
    assert.deepEqual(error.issues.filter(issue=>issue.rule==='SETUP_PLAN_SCHEMA').map(issue=>issue.target).sort(),
      ['setupPlan.paths[0].link.href','setupPlan.paths[0].steps[0].number','setupPlan.paths[0].steps[1]']);
    return true;
  });
  const saved=JSON.parse(await readFile(path.join(work,'validation-events.jsonl'),'utf8'));
  assert.ok(saved.issues.some(issue=>issue.target==='setupPlan.paths[0].steps[0].number'&&/string step number/.test(issue.expected)));
  assert.ok(logs.some(message=>message.includes('setupPlan.paths[0].steps[0].number')));

  await writeFile(guide,brokenLayout);
  let coverageChecked=false;
  await assert.rejects(preflightCandidate(work,'example',brokenLayout,{
    assessCoverage:()=>{coverageChecked=true;return passingCoverage();},onAuthored:()=>{},
  }),error=>error.issues.some(issue=>issue.rule==='STEP_ROUTE_VARIANT')&&
    !error.issues.some(issue=>issue.rule==='SETUP_PLAN_SCHEMA'));
  assert.ok(coverageChecked);
 } finally {
  await rm(work,{recursive:true,force:true});
 }
});

// Valid synthetic PNG fixture; no browser or provider account is used in these tests.
function pngFixture(){
 const crc=bytes=>{let n=0xffffffff;for(const b of bytes){n^=b;for(let i=0;i<8;i++)n=(n>>>1)^((n&1)?0xedb88320:0);}return (n^0xffffffff)>>>0;};
 const chunk=(type,data)=>{const name=Buffer.from(type),len=Buffer.alloc(4),sum=Buffer.alloc(4);len.writeUInt32BE(data.length);sum.writeUInt32BE(crc(Buffer.concat([name,data])));return Buffer.concat([len,name,data,sum]);};
 const header=Buffer.alloc(13);header.writeUInt32BE(1600);header.writeUInt32BE(900,4);header[8]=8;header[9]=2;
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(Buffer.alloc((1600*3+1)*900))),chunk('IEND',Buffer.alloc(0))]);
}

test('real Python annotation preserves repair inputs, reports capture errors, and removes inputs on final success',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'python-capture-'));
 try{
  await mkdir(path.join(dir,'output/example'),{recursive:true});await mkdir(path.join(dir,'.capture-tmp/records'),{recursive:true});await mkdir(path.join(dir,'.capture-tmp/screenshots'),{recursive:true});
  await writeFile(path.join(dir,'output/example/guide.mdx'),'<GuideImage src="/images/article/example/step.svg" />');
  const recordPath=path.join(dir,'.capture-tmp/records/step.json');
  const record={schema_version:1,capture_contract:'screenshot-v1',viewport:{width:1600,height:900},target:null};
  const manifest={schema_version:1,viewport:record.viewport,captures:[{record:'.capture-tmp/records/step.json',screenshot:'.capture-tmp/screenshots/step.png',output:'output/example/images/step.svg',annotation:{mode:'none'}}]};
  await writeFile(recordPath,JSON.stringify(record));await writeFile(path.join(dir,'.capture-tmp/screenshots/step.png'),pngFixture());await writeFile(path.join(dir,'.capture-manifest.json'),JSON.stringify(manifest));
  assert.equal(await buildScreenshotCaptures(dir,'example',{keepIntermediates:true}),1);
  await access(recordPath);assert.match(await readFile(path.join(dir,'output/example/images/step.svg'),'utf8'),/<svg/);
  record.target={selector:'#target',bbox:{x:0,y:0,width:-1,height:20}};manifest.captures[0].annotation={mode:'spotlight',title:'Target',text:'Target'};
  await writeFile(recordPath,JSON.stringify(record));await writeFile(path.join(dir,'.capture-manifest.json'),JSON.stringify(manifest));
  await assert.rejects(buildScreenshotCaptures(dir,'example',{keepIntermediates:true}),error=>error.correctable&&error.code==='TARGET_OUTSIDE_VIEWPORT');
  await access(recordPath);await assert.rejects(access(path.join(dir,'output/example/images')));
  record.target=null;await writeFile(recordPath,JSON.stringify(record));
  assert.equal(await buildScreenshotCaptures(dir,'example'),1);
  await assert.rejects(access(path.join(dir,'.capture-tmp')));await assert.rejects(access(path.join(dir,'.capture-manifest.json')));
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('review logging reports the specific missing TOC target without source prose', async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),'toc-log-'));
  const app=new Session();
  app.drafts=[authoredDraft.replace('toc:', 'toc:\n  - id: missing-target\n    label: private-source-value'),authoredDraft];
  try {
    await runCodex(job,dir,{appServer:app,validateCandidate:()=>reviewCandidate(dir,'example',{
   assessCoverage:passingCoverage,
      buildCaptures:async()=>{},makeWalkthrough:async()=>{},inspect:async()=>({sha256:'ok'}),renderCandidate:async()=>{},
    })});
    const logged=await readFile(path.join(dir,'validation-events.jsonl'),'utf8');
    assert.doesNotMatch(logged,/private-source-value/);
    assert.deepEqual(JSON.parse(logged).issues,[{
      rule:'TOC_TARGET_INELIGIBLE',target:'missing-target',
      expected:'Target a section heading or a stage in a primary method.',tocEntry:1,
    }]);
  } finally { await rm(dir,{recursive:true,force:true}); }
});
