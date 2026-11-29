import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { inputValue, resolveProvider } from '../src/catalog.js';
import { validateEstimateBounds, validatePackage, validateReviewEstimateLinks } from '../src/validate.js';
import { buildWalkthrough } from '../src/build-walkthrough.js';
import { inspectAuthoredGuideLayout } from '../src/guide-layout.js';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
const provider={id:'canva',slug:'canva',name:'Canva'};
const validSvg='<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900" viewBox="0 0 1600 900"><image x="0" y="0" width="1600" height="900" href="data:image/png;base64,AAAA"/></svg>';
test('provider wait estimates link to canonical permission subsets and allow explicit unknown independent waits',()=>{
 const plan={
  paths:[{id:'public-oauth',steps:[
   {kind:'provider',title:'Public review',reviewEstimateRef:'public-scopes'},
   {kind:'provider',title:'Separate security review',unknownEstimate:true},
  ]}],
  permissionReview:{id:'review',appliesToPathIds:['public-oauth'],estimateModel:{},references:[{href:'https://provider.example/docs'}],
   permissions:[
    {id:'profile',approvalEstimate:{low:2,high:5}},
    {id:'files',approvalEstimate:{low:5,high:10}},
    {id:'admin',approvalEstimate:{low:7,high:14}},
   ],
   estimateSets:[{id:'public-scopes',permissionIds:['profile','files'],appliesToPathIds:['public-oauth']}],
  },
 };
 assert.deepEqual(validateReviewEstimateLinks(plan),[]);
 plan.permissionReview.estimateSets[0].permissionIds=['files','profile'];
 assert.match(validateReviewEstimateLinks(plan).join(' '),/canonical ordered permission subset/);
 plan.permissionReview.estimateSets[0].permissionIds=['profile','missing'];
 assert.match(validateReviewEstimateLinks(plan).join(' '),/unknown permission/);
 plan.permissionReview.estimateSets[0].permissionIds=['profile','admin'];
 plan.paths[0].id='managed-oauth';
 assert.match(validateReviewEstimateLinks(plan).join(' '),/not applicable to path/);
 const legacy={paths:[{id:'public-oauth',steps:[{kind:'provider',title:'Review',reviewEstimateRef:'legacy-review'}]}],permissionReview:{id:'legacy-review',estimateModel:{},permissions:[{id:'one',name:'one',approvalEstimate:{low:1,high:2}},{id:'two',name:'two'}]}};
 assert.match(validateReviewEstimateLinks(legacy).join(' '),/every permission in legacy-review/);
 const malformedUnknown={paths:[{id:'public-oauth',steps:[{kind:'agent',title:'Action',unknownEstimate:true}]}]};
 assert.match(validateReviewEstimateLinks(malformedUnknown).join(' '),/only valid for provider wait/);
 assert.match(validateReviewEstimateLinks({paths:[{id:'public-oauth',steps:[{kind:'provider',title:'Wait',reviewEstimateRef:'missing'}]}]}).join(' '),/has no permission review/);
});
test('estimate bounds report a field-specific error when the upper bound is below the lower bound',()=>{
 const plan={
  paths:[{id:'oauth',steps:[{estimate:{low:20,high:5}},{estimate:{low:1,high:2}}]}],
  permissionReview:{permissions:[{approvalEstimate:{low:14,high:7}}]},
 };
 assert.deepEqual(validateEstimateBounds(plan),[
  {rule:'ESTIMATE_RANGE_INVERTED',target:'setupPlan.paths[0].steps[0].estimate',expected:'Set the lower bound (low) to a number less than or equal to the upper bound (high).'},
  {rule:'ESTIMATE_RANGE_INVERTED',target:'setupPlan.permissionReview.permissions[0].approvalEstimate',expected:'Set the lower bound (low) to a number less than or equal to the upper bound (high).'},
 ]);
});
test('requests share jobs, enforce one worker, and create bounded fresh retries',()=>{
 const s=new Store(':memory:'); const a=s.request(provider), b=s.request(provider); assert.equal(a.job.id,b.job.id); assert.notEqual(a.requestId,b.requestId);
 const job=s.claim('a',100000); assert.equal(job.id,a.job.id); assert.equal(s.claim('b',100000),null); assert.equal(s.heartbeat(job.id,'b',10000),false); s.update(job.id,'a',{state:'failed',error:'Validation failed: Missing screenshots'}); const retry=s.request(provider); assert.equal(retry.status,'requested'); assert.notEqual(retry.job.id,job.id); assert.equal(retry.job.kind,'retry'); assert.equal(s.claim('b',10000).id,retry.job.id);
});
test('expired lease keeps the global queue locked until same-thread browser cleanup is confirmed',()=>{
 const s=new Store(':memory:');const a=s.request(provider);s.claim('one',10000);s.update(a.job.id,'one',{thread_id:'codex-thread'});const slack=s.request({id:'slack',slug:'slack',name:'Slack'}).job;s.db.prepare('UPDATE jobs SET lease_until=? WHERE id=?').run(Date.now()-1,a.job.id);
 const cleanup=s.claim('two',10000);assert.equal(cleanup.id,a.job.id);assert.equal(cleanup.state,'cleanup_pending');assert.equal(s.claim('three',10000),null);assert.equal(s.request(provider).job.id,a.job.id);
 const now=Date.now();s.update(a.job.id,'two',{browser_closed_at:now,cleanup_turn_completed_at:now});assert.equal(s.completeCleanup(a.job.id,'two'),true);
 const retry=s.request(provider);assert.equal(retry.status,'requested');assert.notEqual(retry.job.id,a.job.id);assert.equal(s.claim('three',10000).id,slack.id);s.update(slack.id,'three',{state:'failed',error:'test completed'});assert.equal(s.claim('four',10000).id,retry.job.id);
});
test('a failed guide job never imposes a provider-specific retry cap',()=>{const s=new Store(':memory:');let job=s.request(provider).job;for(let i=0;i<5;i++){s.claim('worker',10000);s.update(job.id,'worker',{state:'failed',error:'Validation failed'});const next=s.request(provider);assert.equal(next.status,'requested');assert.notEqual(next.job.id,job.id);job=next.job;}});
test('published guides short circuit normal requests',()=>{const s=new Store(':memory:');s.upsertPublished({provider_id:'canva',slug:'canva',title:'Canva',url:'https://example.com/auth/canva'});assert.equal(s.request(provider).status,'available');assert.equal(s.request(provider,{revision:true}).job.kind,'revision');});
test('catalog resolves exact names and only matching provider domains',async()=>{const fetcher=async()=>({ok:true,json:async()=>({items:[{slug:'canva',name:'Canva',meta:{app_url:'https://canva.com'}},{slug:'canvas',name:'Canvas',meta:{app_url:'https://canvas.com'}}]})}); const cfg={composioKey:'x',composioBase:'https://example.com'};assert.equal((await resolveProvider('Canva',cfg,fetcher)).provider.id,'canva');assert.equal((await resolveProvider('https://docs.canva.com/a',cfg,fetcher)).provider.id,'canva');assert.equal((await resolveProvider('https://evil.com',cfg,fetcher)).status,'unsupported');assert.throws(()=>inputValue('http://127.0.0.1/a'));assert.throws(()=>inputValue('https://u:p@example.com'));});
test('canonical request IDs resolve from the local catalog snapshot without network access',async()=>{const {findCatalogProvider}=await import('../src/local-catalog.js');const dir=await mkdtemp(path.join(tmpdir(),'local-catalog-'));const catalogPath=path.join(dir,'toolkits.json');try{await writeFile(catalogPath,JSON.stringify({toolkits:[{id:'google_sheets',slug:'google-sheets',name:'Google Sheets'},{id:'discord',slug:'discord',name:'Discord'}]}));assert.deepEqual(await findCatalogProvider('discord',{catalogPath}),{id:'discord',slug:'discord',name:'Discord'});assert.deepEqual(await findCatalogProvider('google-sheets',{catalogPath}),{id:'google_sheets',slug:'google-sheets',name:'Google Sheets'});assert.equal(await findCatalogProvider('unknown',{catalogPath}),null);}finally{await rm(dir,{recursive:true,force:true});}});
test('validator checks walkthrough images, contents and section order',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'guide-test-'));
 try {
  await mkdir(path.join(dir,'images'));
  const source=`---\ntitle: Example\norder: 1\ndestination: internal\nreadTime: 2\ndraft: true\ntoc:\n  - id: interactive-walkthrough\n    label: Interactive walkthrough\n  - id: setup\n    label: Setup\n---\n<InteractiveWalkthrough id="interactive-walkthrough" title="Example setup" steps={[{ image: "/images/article/example/step.svg", alt: "Example settings", title: "Example: Open settings" }]} />\n<section className="guide-content-section" aria-labelledby="setup">\n<h2 id="setup">Setup</h2>\n<GuideImage src="/images/article/example/step.svg" alt="Example settings" walkthroughTitle="Example: Open settings" />\n</section>\n`;
  await writeFile(path.join(dir,'guide.mdx'),source);
  await writeFile(path.join(dir,'images','step.svg'),Buffer.from(validSvg));
  assert.deepEqual((await validatePackage(dir,'example')).errors,[]);
  await rm(path.join(dir,'images','step.svg'));
  assert.match((await validatePackage(dir,'example')).errors.join(' '),/Missing image: step.svg/);
  await writeFile(path.join(dir,'images','extra.svg'),Buffer.from(validSvg));
  await writeFile(path.join(dir,'guide.mdx'),source.replace('alt: "Example settings"','alt: ""')+'\n<a href="#missing">Link</a>');
  const errors=(await validatePackage(dir,'example')).errors.join(' ');
  assert.match(errors,/Invalid walkthrough image/); assert.match(errors,/Unexpected image file/); assert.match(errors,/Unresolved anchor/);
  await writeFile(path.join(dir,'guide.mdx'),source.replace('  - id: interactive-walkthrough\n    label: Interactive walkthrough\n',''));
  assert.match((await validatePackage(dir,'example')).errors.join(' '),/TOC IDs must match walkthrough/);
  await writeFile(path.join(dir,'guide.mdx'),source.replace('walkthroughTitle="Example: Open settings"','walkthroughTitle="Wrong title"'));
  assert.match((await validatePackage(dir,'example')).errors.join(' '),/different title/);
  const collision=source.replace('title: "Example: Open settings" }]}',
    'title: "Example: Open settings" }, { image: "/images/article/example/step.svg", alt: "Example", title: "Different title" }]}');
  await writeFile(path.join(dir,'guide.mdx'),collision);
  assert.ok((await validatePackage(dir,'example')).issues.some(issue=>
    issue.rule==='WALKTHROUGH_IMAGE_METADATA'&&issue.target==='/images/article/example/step.svg'));
  await writeFile(path.join(dir,'guide.mdx'),source.replace('<GuideImage src="/images/article/example/step.svg" alt="Example settings" walkthroughTitle="Example: Open settings" />',''));
  assert.match((await validatePackage(dir,'example')).errors.join(' '),/not present in guide/);
 } finally {await rm(dir,{recursive:true,force:true});}
});
test('GuideImage external fallbacks appear in the matching walkthrough route',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'guide-external-image-test-'));
 try {
  await mkdir(path.join(dir,'images'));
  const original=await readFile(new URL('./fixtures/example-guide.mdx',import.meta.url),'utf8');
  const external=original.replace(
   '<GuideImage src="/images/article/example/01-create-app.svg" alt="Example developer settings with the create OAuth app control highlighted" walkthroughTitle="Example: Create an OAuth app" walkthroughStage="provider-setup" walkthroughPath="custom-oauth" />',
   '<GuideImage src="/images/article/example/01-create-app.svg" alt="Example developer settings with the create OAuth app control highlighted" walkthroughTitle="Example: Create an OAuth app" sourceKind="external" walkthroughStage="provider-setup" walkthroughPath="custom-oauth" attribution="Provider documentation" />');
  await writeFile(path.join(dir,'guide.mdx'),external);
  for(const name of ['01-create-app.svg','02-choose-permissions.svg','03-register-callback.svg','04-create-auth-config.svg','05-start-connection.svg','06-authorize-account.svg','07-verify-connection.svg','08-managed-config.svg']) await writeFile(path.join(dir,'images',name),Buffer.from(validSvg));
  const parsed=inspectAuthoredGuideLayout(external).guide.screenshots.find(image=>image.sourceKind==='external');
  assert.equal(parsed.attribution,'Provider documentation');
  assert.equal(parsed.path,'custom-oauth');
  assert.equal(parsed.stage,'provider-setup');
  await buildWalkthrough(dir);
  const built=await readFile(path.join(dir,'guide.mdx'),'utf8');
  const player=built.match(/<InteractiveWalkthrough\b[\s\S]*?\/>/)[0];
  assert.match(player,/01-create-app\.svg/);
  assert.match(built,/sourceKind="external"[^>]*attribution="Provider documentation"/);
  assert.deepEqual((await validatePackage(dir,'example')).errors,[]);
 } finally {await rm(dir,{recursive:true,force:true});}
});
test('validator reports a missing guide as a validation error instead of ENOENT',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'guide-empty-test-'));
 try {assert.deepEqual((await validatePackage(dir,'example')).errors,['Missing or invalid guide.mdx']);}
 finally {await rm(dir,{recursive:true,force:true});}
});

test('a sourced guide without actionable route images keeps its written outline and has no player', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'guide-without-player-'));
  try {
    const original = await readFile(new URL('./fixtures/example-guide.mdx', import.meta.url), 'utf8');
    const written = original.replace(/^<GuideImage [^\n]+\n/gm, '')
      .replace(/<div slot="details">\s*<\/div>\n/g, '')
      .replace('id: "custom-oauth",', 'id: "custom-oauth", walkthrough: "written-only",')
      .replace('id: "managed-oauth",', 'id: "managed-oauth", walkthrough: "written-only",');
    const guide = path.join(dir, 'guide.mdx');
    const evidence = { documentedSteps: Array.from({length: 8}, (_, i) => ({
      routeId: 'custom-oauth', stepId: `example-step-${i+1}`,
    })) };
    const inline = [
      '<GuideImage src="/images/article/example/entry.svg" alt="Entry screen" walkthroughTitle="Open settings" walkthroughStage="navigation" />',
      '<GuideImage src="/images/article/example/entry.svg" alt="Entry screen" walkthroughTitle="Open settings" walkthroughPath="shared" />',
    ];
    for (const image of ['', ...inline]) {
      if (image) {
        await mkdir(path.join(dir, 'images'), {recursive: true});
        await writeFile(path.join(dir, 'images/entry.svg'), validSvg);
      }
      await writeFile(guide, written.replace(/(<GuideStep id="example-step-1"[^\n]+)\n/, `$1\n${image ? `\n${image}\n\n` : ''}`));
      await buildWalkthrough(dir);
      const candidate = await validatePackage(dir, 'example', evidence);
      assert.deepEqual(candidate.errors, []);
      assert.match(candidate.source, /export const sectionOutline = true;/);
      assert.doesNotMatch(candidate.source, /InteractiveWalkthrough|id: interactive-walkthrough/);
      assert.deepEqual(candidate.images, image ? ['entry.svg'] : []);
    }
    assert.ok((await validatePackage(dir, 'example')).issues.some(issue => issue.rule === 'STEP_CAPTURE_REQUIRED'));
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('validator accepts branched walkthroughs and requires path targets',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'guide-branch-test-'));
 try {
  await mkdir(path.join(dir,'images'));
  const source=`---\ntitle: Example\norder: 1\ndestination: internal\nreadTime: 2\ndraft: true\ntoc:\n  - id: interactive-walkthrough\n    label: Interactive walkthrough\n  - id: custom\n    label: Custom\n  - id: managed\n    label: Managed\n---\n<InteractiveWalkthrough id="interactive-walkthrough" title="Example" steps={[]} paths={[{id:"custom",label:"Custom",href:"#custom",steps:[{image:"/images/article/example/step.svg",alt:"Settings",title:"Open settings"}]},{id:"managed",label:"Managed",href:"#managed",steps:[]}]} />\n<section className="guide-content-section" aria-labelledby="custom">\n<h2 id="custom">Custom</h2>\n<GuideImage src="/images/article/example/step.svg" alt="Settings" walkthroughTitle="Open settings" />\n</section>\n<section className="guide-content-section" aria-labelledby="managed">\n<h2 id="managed">Managed</h2>\n</section>\n`;
  await writeFile(path.join(dir,'guide.mdx'),source);
  await writeFile(path.join(dir,'images','step.svg'),Buffer.from(validSvg));
  assert.deepEqual((await validatePackage(dir,'example')).errors,[]);
  const shared=source.replace('href:"#managed",steps:[]','href:"#managed",steps:[{image:"/images/article/example/step.svg",alt:"Settings",title:"Open settings"}]');
  await writeFile(path.join(dir,'guide.mdx'),shared);
  assert.deepEqual((await validatePackage(dir,'example')).errors,[]);
  await writeFile(path.join(dir,'guide.mdx'),source.replace('href:"#managed"','href:"#missing"'));
  assert.match((await validatePackage(dir,'example')).errors.join(' '),/Unresolved walkthrough path #missing/);
 } finally {await rm(dir,{recursive:true,force:true});}
});

test('contract guide example passes candidate validation with its walkthrough images',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'guide-example-test-'));
 try {
  await mkdir(path.join(dir,'images'));
  const source=await readFile(new URL('./fixtures/example-guide.mdx',import.meta.url),'utf8');
  await writeFile(path.join(dir,'guide.mdx'),source);
  for(const name of ['01-create-app.svg','02-choose-permissions.svg','03-register-callback.svg','04-create-auth-config.svg','05-start-connection.svg','06-authorize-account.svg','07-verify-connection.svg','08-managed-config.svg']) await writeFile(path.join(dir,'images',name),Buffer.from(validSvg));
  await buildWalkthrough(dir);
  const complete=await validatePackage(dir,'example');
  assert.deepEqual(complete.errors,[]);
  assert.equal(complete.frontmatter.toc[0].label,'Setup preview');
  assert.match(complete.source, /mode="preview"/);
  const playerMarkup=complete.source.match(/<InteractiveWalkthrough\b[\s\S]*?\/>/)[0];
  assert.match(playerMarkup,/02-choose-permissions\.svg[^}]+actor: "mixed"/);
  assert.match(playerMarkup,/06-authorize-account\.svg[^}]+actor: "manual"/);
  assert.match(playerMarkup,/id: "managed-oauth"[^\n]+08-managed-config\.svg/);
  assert.ok(complete.images.includes('08-managed-config.svg'));
  const secondaryTimelineTitle = 'number: "2", title: "Connect your Example account"';
  await writeFile(path.join(dir,'guide.mdx'),complete.source.replace(secondaryTimelineTitle, 'number: "2", title: "Connect your account"'));
  assert.ok((await validatePackage(dir,'example')).issues.some(issue=>issue.rule==='TIMELINE_STEP_MISMATCH'&&issue.target==='managed-oauth#step-2'));
  assert.match(complete.source,/export const sectionOutline = true;/);
  assert.doesNotMatch(complete.source,/aria-label="Step icon legend"/);

  const withLegend=complete.source.replace('export const setupPlan = {', 'export const setupPlan = { legend: { agent: "A long explanation instead of a shared label." },');
  await writeFile(path.join(dir,'guide.mdx'),withLegend);
  assert.ok((await validatePackage(dir,'example')).issues.some(issue=>issue.rule==='SETUP_LEGEND_OVERRIDE'&&issue.target==='setupPlan.legend'));

  for (const [id,label] of [['troubleshooting','Troubleshooting'],['production-readiness','Production readiness']]) {
    const toc=`  - id: ${id}\n    label: ${label}\n`;
    const start=`<section className="guide-content-section" aria-labelledby="${id}">\n<h2 id="${id}">${label}</h2>\n`;
    const followUp=`${start}<ol><li>Check the documented requirements.</li></ol>\n</section>\n`;
    const withFollowUp=complete.source.replace('\n---\n',`\n${toc}---\n`)+`\n${followUp}`;
    await writeFile(path.join(dir,'guide.mdx'),withFollowUp);
    assert.deepEqual((await validatePackage(dir,'example')).errors,[]);

    const misplacedStep=`<div className="guide-step-list">
<GuideStep id="follow-up-action" title="Step 9: Submit for review" actor="manual" variant="secondary">
<p>Submit the application for review.</p>
</GuideStep>
</div>
`;
    await writeFile(path.join(dir,'guide.mdx'),withFollowUp.replace(start,start+misplacedStep));
    assert.ok((await validatePackage(dir,'example')).issues.some(issue=>issue.rule==='FOLLOW_UP_SECTION_STEP'&&issue.target==='follow-up-action'));

    const laterRoute='<section className="guide-content-section" aria-labelledby="use-managed-oauth">';
    const premature=complete.source.replace('  - id: use-managed-oauth',toc+'  - id: use-managed-oauth')
      .replace(laterRoute,`${followUp}\n${laterRoute}`);
    await writeFile(path.join(dir,'guide.mdx'),premature);
    assert.ok((await validatePackage(dir,'example')).issues.some(issue=>issue.rule==='FOLLOW_UP_SECTION_ORDER'&&issue.target===id));
  }

  await writeFile(path.join(dir,'guide.mdx'),complete.source.replace('title="Step 1: Create a managed Auth Config" actor="agent" variant="secondary"', 'title="Step 1: Create a managed Auth Config" actor="agent"'));
  assert.match((await validatePackage(dir,'example')).errors.join(' '),/must use the secondary variant/);
  await writeFile(path.join(dir,'guide.mdx'),complete.source.replace(/<p>In your Composio project, select Example and choose .*?<\/p>\n/, ''));
  assert.match((await validatePackage(dir,'example')).errors.join(' '),/needs a visible instruction/);

  const mixedStepTitle = source.match(/<GuideStep id="example-step-2" title="Step 2: ([^"]+)" actor="mixed"/)[1];
  const mixedTimeline = `number: "2", title: "${mixedStepTitle}", kind: "mixed"`;
  assert.ok(complete.source.includes(mixedTimeline));
  await writeFile(path.join(dir,'guide.mdx'),complete.source.replace(mixedTimeline,mixedTimeline.replace('kind: "mixed"','kind: "agent"')));
  assert.match((await validatePackage(dir,'example')).errors.join(' '),/must use timeline kind "mixed" for actor "mixed"/);

  const capturedStep = '<GuideStep id="example-step-1" title="Step 1: Create an OAuth app" actor="agent">\n';
  const readerNote = '<Note label="ACCESS REQUIRED:" text="Ask a workspace administrator for developer access before opening Apps." />\n';
  assert.ok(complete.source.includes(capturedStep));
  await writeFile(path.join(dir,'guide.mdx'),complete.source.replace(capturedStep,capturedStep+readerNote));
  assert.deepEqual((await validatePackage(dir,'example')).errors,[]);
  await writeFile(path.join(dir,'guide.mdx'),complete.source.replace('<div slot="details">\n','<div slot="details">\n'+readerNote));
  assert.match((await validatePackage(dir,'example')).errors.join(' '),/ACCESS REQUIRED note in the default slot/);

  const stageHeading='<h3 id="configure-composio">Configure Composio</h3>';
  const nestedStage=`<div>\n${stageHeading}\n</div>`;
  assert.throws(() => inspectAuthoredGuideLayout(source.replace(stageHeading,nestedStage)), {code:'INVALID_AUTHORED_TOC'});
  await writeFile(path.join(dir,'guide.mdx'),complete.source.replace(stageHeading,nestedStage));
  assert.match((await validatePackage(dir,'example')).errors.join(' '),/TOC stage #configure-composio must be a direct h3/);

  const reason='Open the provider app after signing in.';
  const note = `<Note label="ACCESS REQUIRED:" text="${reason}" />\n`;
  const authorizeStep = '<GuideStep id="example-step-7" title="Step 7: Authorize the Example account" actor="manual">\n';
  const partial=source
    .replace(/walkthroughStage="provider-setup"/g,'walkthroughStage="navigation"')
    .replace(/<GuideImage [^\n]+walkthroughStage="connection"[^\n]*\/>\n/g,'')
    .replace(/(title: "(?:Start authorization for an application user|Authorize the Example account)", kind: "(?:agent|manual)",)/g,
      `$1 screenshotBlocker: "${reason}",`)
    .replace(`</GuideStep>\n\n${authorizeStep}`, `${note}</GuideStep>\n\n${authorizeStep}`);
  await writeFile(path.join(dir,'guide.mdx'),partial);
  await rm(path.join(dir,'images','05-start-connection.svg'));
  await rm(path.join(dir,'images','06-authorize-account.svg'));
  await buildWalkthrough(dir);
  const preview=await validatePackage(dir,'example');
  assert.deepEqual(preview.errors,[]);
  assert.equal(preview.frontmatter.toc[0].label,'Setup preview');
  const player=preview.source.match(/<InteractiveWalkthrough\b[\s\S]*?\/>/)[0];
  assert.match(player,/mode="preview"/);
  assert.doesNotMatch(player,/writtenPaths/);
  await writeFile(path.join(dir,'guide.mdx'),preview.source.replace(player,
    player.replace('mode="preview"', 'mode="preview" writtenPaths={[]}')));
  assert.match((await validatePackage(dir,'example')).errors.join(' '),/Remove writtenPaths/);
  assert.doesNotMatch(player,/01-create-app\.svg/);
  assert.ok(preview.images.includes('01-create-app.svg'));
  await writeFile(path.join(dir,'guide.mdx'),preview.source.replace(
    /("Start authorization for an application user", kind: "agent",) screenshotBlocker: "[^"]+",/,
    '$1',
  ));
  assert.ok((await validatePackage(dir,'example')).issues.some(issue =>
    issue.rule==='STEP_CAPTURE_REQUIRED' && issue.target==='custom-oauth#step-6'));
  assert.deepEqual((await validatePackage(dir,'example',{
    noUiSteps: [{ routeId: 'custom-oauth', stepId: 'example-step-6' }],
  })).errors,[]);
  assert.deepEqual((await validatePackage(dir,'example',{
    documentedSteps: [{ routeId: 'custom-oauth', stepId: 'example-step-6' }],
  })).errors,[]);
  await writeFile(path.join(dir,'guide.mdx'),preview.source.replace(authorizeStep, authorizeStep + note));
  assert.match((await validatePackage(dir,'example')).errors.join(' '),/example-step-7 repeats an ACCESS REQUIRED note/);
 } finally {await rm(dir,{recursive:true,force:true});}
});

test('GitHub merge rejects changes to the validated commit',async()=>{
 const { GitHub }=await import('../src/github.js'); const calls=[]; let head='different';
 const gh=new GitHub({owner:'o',repository:'r',branch:'main'}); gh.request=async(method,endpoint,body)=>{calls.push({method,endpoint,body});if(endpoint.endsWith('/pulls/7'))return {head:{sha:head},state:'open',merged:false};if(endpoint.endsWith('/merge'))return {merged:true};throw Error(endpoint)};
 const job={pr_number:7,head_sha:'abc'};
 assert.equal(await gh.review(job),'changed');
 head='abc';
 assert.equal(await gh.review(job),'waiting');
 job.validation=JSON.stringify({coverage:{requiresReview:true}});
 assert.equal(await gh.review(job),'waiting');
 assert.equal(calls.some(c=>c.method==='PUT'),false);
 job.validation=JSON.stringify({coverage:{requiresReview:false}});
 assert.equal(await gh.review(job),'merged');
 assert.equal(calls.at(-1).body.sha,'abc');
});

test('catalog sync paginates and preserves the previous file on failed refresh',async()=>{
 const {syncCatalog}=await import('../src/sync-catalog.js'); const dir=await mkdtemp(path.join(tmpdir(),'catalog-test-')); const destination=path.join(dir,'toolkits.json'); const cfg={composioKey:'secret',composioBase:'https://example.com'}; let n=0;
 try {
  const fetcher=async()=>({ok:true,json:async()=>++n===1?{items:[{slug:'canva',name:'Canva',meta:{app_url:'https://www.canva.com'}}],next_cursor:'next'}:{items:[{slug:'google_sheets',name:'Google Sheets',meta:{app_url:'https://sheets.google.com'}},{slug:'_1password',name:'1password',meta:{app_url:'https://1password.com'}}],next_cursor:null}});
  const result=await syncCatalog(cfg,{destination,fetcher}); assert.equal(result.toolkits.length,3); assert.deepEqual(result.toolkits.find(x=>x.id==='canva').domains,['canva.com']); assert.equal(result.toolkits.find(x=>x.id==='_1password').slug,'1password');
  const {readFile}=await import('node:fs/promises'); const before=await readFile(destination,'utf8');
  await assert.rejects(syncCatalog(cfg,{destination,fetcher:async()=>({ok:false,status:503})}),/503/); assert.equal(await readFile(destination,'utf8'),before);
 } finally {await rm(dir,{recursive:true,force:true});}
});

test('toolkit search supports partial names, IDs, slugs and website domains',async()=>{
 const {searchToolkits}=await import('../../frontend/src/scripts/toolkit-search.js'); const catalog=[{id:'google_sheets',slug:'google-sheets',name:'Google Sheets',domains:['sheets.google.com']},{id:'canva',slug:'canva',name:'Canva',domains:['canva.com']}];
 for(const query of ['goog','sheets','google-she','https://sheets.google.com/a','sheets.google']) assert.equal(searchToolkits(catalog,query)[0]?.id,'google_sheets',query);
 assert.equal(searchToolkits(catalog,'https://canva.com.evil.com').length,0);
 const related=[{id:'discord',slug:'discord',name:'Discord',domains:[]},{id:'discordbot',slug:'discordbot',name:'Discord Bot',domains:['discord.com']}]; assert.equal(searchToolkits(related,'https://discord.com').length,2);
});

test('CORS permits only configured frontend origins', async()=>{const {corsHeaders}=await import('../src/cors.js');assert.equal(corsHeaders('http://127.0.0.1:4321')['access-control-allow-origin'],'http://127.0.0.1:4321');assert.equal(corsHeaders('https://evil.example')['access-control-allow-origin'],undefined);assert.equal(corsHeaders('https://custom.example','https://custom.example')['access-control-allow-origin'],'https://custom.example');});

test('local guide lookup finds published guides and ignores drafts',async()=>{
 const {findPublishedGuide}=await import('../src/local-guides.js'); const dir=await mkdtemp(path.join(tmpdir(),'published-guides-'));
 try {await writeFile(path.join(dir,'canva.mdx'),'---\ntitle: How to connect Canva to Composio\ndestination: internal\ndraft: false\n---\n'); await writeFile(path.join(dir,'slack.mdx'),'---\ntitle: How to connect Slack to Composio\ndraft: true\n---\n'); const cfg={publicBase:'https://guides.example'};assert.equal((await findPublishedGuide({id:'canva',name:'Canva'},cfg,dir)).url,'https://guides.example/auth/canva');assert.equal(await findPublishedGuide({id:'slack',name:'Slack'},cfg,dir),null);}finally{await rm(dir,{recursive:true,force:true});}
});
