import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { buildScreenshotCaptures } from '../src/screenshot-capture.js';
import { assessResearchCoverage } from '../src/research-coverage.js';

const capture = i => ({record:`.capture-tmp/records/${i}.json`,screenshot:`.capture-tmp/screenshots/${i}.png`,output:`output/example/images/${i}.svg`,annotation:{mode:'none'}});
async function fixture(fn) {
  const workspace=await mkdtemp(path.join(tmpdir(),'guide-capture-'));
  try {
    await mkdir(path.join(workspace,'output/example/images'),{recursive:true});
    await mkdir(path.join(workspace,'.capture-tmp/records'),{recursive:true});
    await writeFile(path.join(workspace,'output/example/guide.mdx'),'<p>No images.</p>');
    await fn(workspace);
  } finally {await rm(workspace,{recursive:true,force:true});}
}
const writeManifest = (workspace,captures) => writeFile(path.join(workspace,'.capture-manifest.json'),JSON.stringify({schema_version:1,viewport:{width:1600,height:900},captures}));

test('a guide without screenshots needs no manifest and clears stale candidate images',async()=>fixture(async workspace=>{
  await writeFile(path.join(workspace,'output/example/images/stale.svg'),'stale');
  assert.equal(await buildScreenshotCaptures(workspace,'example'),0);
  await assert.rejects(access(path.join(workspace,'output/example/images/stale.svg')));
  await assert.rejects(access(path.join(workspace,'.capture-tmp')));
}));

test('an empty manifest is valid only without referenced guide images',async()=>fixture(async workspace=>{
  await writeManifest(workspace,[]);
  assert.equal(await buildScreenshotCaptures(workspace,'example',{keepIntermediates:true}),0);
  await writeFile(path.join(workspace,'output/example/guide.mdx'),'<GuideImage src="/images/article/example/step.svg" />');
  await assert.rejects(buildScreenshotCaptures(workspace,'example'),error=>
    error.issues.some(issue=>issue.rule==='CAPTURE_REFERENCE_MISSING'&&issue.target==='step.svg'));
}));

test('referenced images require a manifest and report a repairable guide error',async()=>fixture(async workspace=>{
  await writeFile(path.join(workspace,'output/example/guide.mdx'),'<GuideImage src="/images/article/example/step.svg" />');
  await assert.rejects(buildScreenshotCaptures(workspace,'example'),error=>error.code==='MISSING_CAPTURE_MANIFEST'&&error.correctable);
  await assert.rejects(access(path.join(workspace,'.capture-tmp')));
}));

test('unreferenced captures are excluded before file preflight and inputs survive only during repair',async()=>fixture(async workspace=>{
  await writeManifest(workspace,[capture('unused')]);
  await writeFile(path.join(workspace,'output/example/images/stale.svg'),'stale');
  assert.equal(await buildScreenshotCaptures(workspace,'example',{keepIntermediates:true}),0);
  await access(path.join(workspace,'.capture-manifest.json'));
  await assert.rejects(access(path.join(workspace,'output/example/images/stale.svg')));
  assert.equal(await buildScreenshotCaptures(workspace,'example'),0);
  await assert.rejects(access(path.join(workspace,'.capture-manifest.json')));
}));

test('guide adapter allows up to 200 captures and rejects more, while enforcing job paths and references',async()=>fixture(async workspace=>{
  const cases=[
    [Array.from({length:201},(_,i)=>capture(i)),/more than 200 entries/],
    [[{...capture('step'),record:'generic/step.json'}],/under .capture-tmp/],
    [[{...capture('step'),output:'rendered/step.svg'}],/under output\/example\/images/],
    [[{...capture('step'),output:'output/another-guide/images/step.svg'}],/under output\/example\/images/],
    [[capture('other')],/without a capture: step.svg/],
  ];
  await writeFile(path.join(workspace,'output/example/guide.mdx'),'<GuideImage src="/images/article/example/step.svg" />');
  for(const [captures,message] of cases){
    await writeManifest(workspace,captures);
    await assert.rejects(buildScreenshotCaptures(workspace,'example',{keepIntermediates:true}),error=>error.code==='INVALID_CAPTURE_MANIFEST'&&error.correctable&&message.test(error.message));
  }
  await writeFile(path.join(workspace,'output/example/guide.mdx'),'<p>No images.</p>');
  await writeManifest(workspace,Array.from({length:200},(_,i)=>capture(i)));
  assert.equal(await buildScreenshotCaptures(workspace,'example',{keepIntermediates:true}),0);
}));

test('an external reference uses the capture builder and stays outside live evidence coverage', async () => fixture(async workspace => {
  const entry = {
    kind: 'external',
    screenshot: '.capture-tmp/screenshots/redirects.png',
    output: 'output/example/images/redirects.svg',
    annotation: { mode: 'callout', title: 'Register the redirect', text: 'Enter the callback URL from the Auth Config.' },
    provenance: {
      routeId: 'oauth', stepId: 'redirects', stateId: 'redirect-editor',
      sourcePageUrl: 'https://docs.example.org/oauth',
      directImageUrl: 'https://docs.example.org/images/redirects.png',
      retrievedOn: '2026-01-01', reuseBasis: 'Documented permission to reuse.',
      attribution: 'Example Docs',
    },
  };
  const guide = `export const setupPlan = { paths: [{ id: "oauth", link: { href: "#oauth" }, steps: [] }] };

<section className="guide-content-section" aria-labelledby="oauth">
<div className="guide-step-list">
<GuideStep id="redirects">
<GuideImage src="/images/article/example/redirects.svg" alt="Redirect editor" walkthroughTitle="Register the redirect" sourceKind="external" walkthroughStage="provider-setup" walkthroughPath="oauth" attribution="Example Docs" />
</GuideStep>
</div>
</section>
`;
  const guidePath = path.join(workspace, 'output/example/guide.mdx');
  const state = {
    id: 'redirect-editor', stepId: 'redirects', stage: 'provider-setup', outcome: 'blocked',
    reason: 'human-verification', surface: 'Redirect editor', action: 'Inspect the redirect editor',
    result: 'The developer portal requires a device verification.',
  };
  const evidence = { version: 1, routes: [{ id: 'oauth', states: [state] }] };
  const evidencePath = path.join(workspace, '.guide-evidence.json');
  await writeFile(guidePath, guide);
  await writeFile(evidencePath, JSON.stringify(evidence));
  await mkdir(path.join(workspace, '.capture-tmp/screenshots'));
  await writeFile(path.join(workspace, entry.screenshot),
    Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC', 'base64'));
  await writeManifest(workspace, [entry]);

  const options = { keepIntermediates: true };
  assert.equal(await buildScreenshotCaptures(workspace, 'example', options), 1);
  assert.match(await readFile(path.join(workspace, entry.output), 'utf8'), /Enter the callback URL/);
  const coverage = await assessResearchCoverage(workspace, guide);
  assert.equal(coverage.counts.captured, 0);
  assert.equal(coverage.counts.blocked, 1);
  assert.equal(coverage.requiresReview, true);
  assert.ok(coverage.issues.some(issue => issue.reason === 'human-verification'));
  assert.ok(!coverage.issues.some(issue => issue.code === 'EVIDENCE_IMAGE_UNMAPPED'));

  await writeFile(guidePath, guide.replace(' sourceKind="external"', ''));
  await assert.rejects(buildScreenshotCaptures(workspace, 'example', options), { code: 'EXTERNAL_IMAGE_KIND_MISMATCH' });
  await writeFile(guidePath, guide.replace('attribution="Example Docs"', 'attribution="Other credit"'));
  await assert.rejects(buildScreenshotCaptures(workspace, 'example', options), { code: 'EXTERNAL_IMAGE_STEP_MISMATCH' });
  await writeFile(guidePath, guide);
  state.asset = 'redirects.svg';
  await writeFile(evidencePath, JSON.stringify(evidence));
  await assert.rejects(buildScreenshotCaptures(workspace, 'example', options), { code: 'EXTERNAL_IMAGE_STATE_MISMATCH' });
}));

test('failed cleanup never traverses a linked guide directory or output ancestor',async()=>fixture(async workspace=>{
  const externalRoot=await mkdtemp(path.join(tmpdir(),'external-images-'));
  const external=path.join(externalRoot,'example');
  try{
    await mkdir(path.join(external,'images'),{recursive:true});await writeFile(path.join(external,'images/keep.svg'),'keep');
    await rm(path.join(workspace,'output/example'),{recursive:true});await symlink(external,path.join(workspace,'output/example'));
    await assert.rejects(buildScreenshotCaptures(workspace,'example'),/real directory/);
    assert.equal(await readFile(path.join(external,'images/keep.svg'),'utf8'),'keep');
    await rm(path.join(workspace,'output'),{recursive:true});await symlink(path.dirname(external),path.join(workspace,'output'));
    const slug=path.basename(external);
    await assert.rejects(buildScreenshotCaptures(workspace,slug),/real directory/);
    assert.equal(await readFile(path.join(external,'images/keep.svg'),'utf8'),'keep');
  }finally{await rm(externalRoot,{recursive:true,force:true});}
}));
