import test from 'node:test';
import assert from 'node:assert/strict';
import { access, cp, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { deflateSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildCaptures, CaptureError, preflightCaptures, readCaptureManifest, validateCaptureManifest } from '../index.js';

const exec = promisify(execFile);
const packageDir = fileURLToPath(new URL('../', import.meta.url));
const makeManifest = () => ({ schema_version: 1, viewport: { width: 1600, height: 900 }, captures: [
  { record: 'records/step.json', screenshot: 'screens/step.png', output: 'rendered/step.svg', annotation: { mode: 'none' } },
] });
const record = { capture_contract: 'screenshot-v1', viewport: { width: 1600, height: 900 }, target: null };

function pngFixture(width = 1600, height = 900, metadata = '') {
  const crc = bytes => { let n=0xffffffff; for(const b of bytes){n^=b;for(let i=0;i<8;i++)n=(n>>>1)^((n&1)?0xedb88320:0);}return(n^0xffffffff)>>>0; };
  const chunk = (type,data) => {const name=Buffer.from(type),len=Buffer.alloc(4),sum=Buffer.alloc(4);len.writeUInt32BE(data.length);sum.writeUInt32BE(crc(Buffer.concat([name,data])));return Buffer.concat([len,name,data,sum]);};
  const header=Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;header[9]=2;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),...(metadata ? [chunk('tEXt',Buffer.from(`Comment\0${metadata}`))] : []),chunk('IDAT',deflateSync(Buffer.alloc((width*3+1)*height))),chunk('IEND',Buffer.alloc(0))]);
}

const externalCapture = () => ({
  kind: 'external', screenshot: '.capture-tmp/screenshots/external.png', output: 'output/demo/images/external.svg',
  annotation: { mode: 'callout', title: 'Reusable consent example', text: 'Observed on public provider documentation.' },
  provenance: { routeId: 'oauth-consent', stepId: 'review', stateId: 'provider-consent', sourcePageUrl: 'https://docs.example.org/oauth', directImageUrl: 'https://cdn.example.org/consent.png', retrievedOn: '2026-11-24', reuseBasis: 'Provider documentation permits reuse.', attribution: 'Example Provider' },
});

async function fixture(fn) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'capture package '));
  const manifest = makeManifest();
  try {
    for (const folder of ['records','screens']) await mkdir(path.join(workspace,folder));
    await writeFile(path.join(workspace,'records/step.json'),JSON.stringify(record));
    await writeFile(path.join(workspace,'screens/step.png'),pngFixture());
    await writeFile(path.join(workspace,'captures.json'),JSON.stringify(manifest));
    await fn(workspace,manifest);
  } finally { await rm(workspace,{recursive:true,force:true}); }
}

test('capture format accepts generic paths and leaves guide capture limits to the backend', () => {
  const manifest = makeManifest();
  assert.equal(validateCaptureManifest(manifest),manifest);
  manifest.captures = Array.from({length:201},(_,i)=>({...manifest.captures[0],record:`records/${i}.json`,screenshot:`screens/${i}.png`,output:`rendered/${i}.svg`}));
  assert.equal(validateCaptureManifest(manifest).captures.length,201);
});

test('capture format rejects invalid metadata, aliases, escaping paths, and conflicting file/directory paths', () => {
  const mutations = [
    m=>{m.schema_version=2;}, m=>{m.viewport.width=100;}, m=>{m.captures=[];},
    m=>{m.captures[0].annotation.mode='invalid';}, m=>{m.captures[0].annotation={mode:'arrow',title:'',text:'text'};},
    m=>{m.captures.push({...m.captures[0]});}, m=>{m.captures=[null];},
    ...['../outside.json','/tmp/outside.json','records/../../outside.json','records/./step.json','records//step.json','C:\\outside.json','records\\step.json'].map(name=>m=>{m.captures[0].record=name;}),
    m=>{m.captures.push({...m.captures[0],record:'records/other.json',screenshot:'screens/other.png',output:'rendered/step.svg/other.svg'});},
  ];
  for(const mutate of mutations){const manifest=makeManifest();mutate(manifest);assert.throws(()=>validateCaptureManifest(manifest),CaptureError);}
});

test('external capture validates its explicit provenance branch and rejects unsafe URLs or record fields', () => {
  const manifest = makeManifest();
  manifest.captures = [externalCapture()];
  assert.equal(validateCaptureManifest(manifest), manifest);
  for (const mutate of [
    c => { c.record = 'records/x.json'; }, c => { c.target = {}; },
    c => { c.provenance.stateId = 'x'.repeat(256); },
    c => { c.provenance.directImageUrl = 'http://docs.example.org/a.png'; },
    c => { c.provenance.sourcePageUrl = 'https://127.0.0.1/private'; },
    c => { c.provenance.directImageUrl = 'https://cdn.example.org/a.png?X-Amz-Signature=abc'; },
    c => { c.provenance.retrievedOn = '2026-02-31'; },
    c => { c.provenance.extra = 'must not be embedded'; },
    c => { c.annotation.extra = 'must not be embedded'; },
  ]) {
    const bad = externalCapture(); mutate(bad);
    assert.throws(() => validateCaptureManifest({ ...manifest, captures: [bad] }), CaptureError);
  }
  const duplicate = externalCapture(); duplicate.output = 'rendered/step.svg';
  assert.throws(() => validateCaptureManifest({ ...manifest, captures: [manifest.captures[0], duplicate] }), CaptureError);
});

test('external capture builds an aspect-preserving untargeted callout SVG and sanitizes image metadata', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'external capture '));
  const manifest = { schema_version: 1, viewport: { width: 1600, height: 900 }, captures: [externalCapture()] };
  try {
    await mkdir(path.join(workspace, '.capture-tmp/screenshots'), { recursive: true });
    await mkdir(path.join(workspace, 'output/demo/images'), { recursive: true });
    await writeFile(path.join(workspace, '.capture-tmp/screenshots/external.png'), pngFixture(1, 1, 'private source metadata'));
    await writeFile(path.join(workspace, '.capture-manifest.json'), JSON.stringify(manifest));
    await buildCaptures(workspace, '.capture-manifest.json', { manifest, keepIntermediates: true });
    const svg = await readFile(path.join(workspace, 'output/demo/images/external.svg'), 'utf8');
    assert.match(svg, /width="1600" height="900"/);
    assert.match(svg, /EXTERNAL REFERENCE/);
    assert.match(svg, /preserveAspectRatio="xMidYMid meet"/);
    assert.match(svg, /"kind":"external"/);
    assert.match(svg, /"routeId":"oauth-consent"/);
    assert.match(svg, /Reusable consent example/);
    assert.doesNotMatch(svg, /xlink:href="data:image\/png/);
    assert.doesNotMatch(svg, /"record"|"target"|must not be embedded/);
    assert.doesNotMatch(svg, /private source metadata/);
    assert.equal((svg.match(/data:image\/png;base64,/g) ?? []).length, 1);
    const footerY = Number(svg.match(/<rect x="0" y="(\d+)" width="1600" height="\d+" fill="#ffffff"\/>/)[1]);
    const shortTextY = [...svg.matchAll(/<text x="48" y="(\d+)"[^>]*>(?:Reusable consent example|Observed on public provider documentation\.)<\/text>/g)].map(match => Number(match[1]));
    assert.equal(shortTextY.length, 2);
    assert.ok(shortTextY.every(y => y >= footerY && y < 900));

    const longCapture = externalCapture();
    delete longCapture.provenance.reuseBasis;
    longCapture.output = 'output/demo/images/external-long.svg';
    longCapture.annotation.title = 'Long title '.repeat(45).slice(0, 500);
    longCapture.annotation.text = 'Long attribution note '.repeat(40).slice(0, 500);
    const longManifest = { ...manifest, captures: [longCapture] };
    await buildCaptures(workspace, '.capture-manifest.json', { manifest: longManifest, keepIntermediates: true });
    const longSvg = await readFile(path.join(workspace, longCapture.output), 'utf8');
    const longFooterY = Number(longSvg.match(/<rect x="0" y="(\d+)" width="1600" height="\d+" fill="#ffffff"\/>/)[1]);
    const longTextYs = [...longSvg.matchAll(/<text x="48" y="(\d+)"[^>]*>/g)].map(match => Number(match[1]));
    assert.ok(longFooterY < 760);
    assert.ok(longTextYs.length > 4);
    assert.ok(longTextYs.every(y => y >= longFooterY && y < 900));
  } finally { await rm(workspace, { recursive: true, force: true }); }
});

test('JSON errors keep file and parse location; serialized JSON records still work',async()=>fixture(async(workspace,manifest)=>{
  const manifestPath=path.join(workspace,'captures.json');
  await writeFile(manifestPath,'{\n  broken: true\n}');
  await assert.rejects(readCaptureManifest(manifestPath),error=>error.code==='INVALID_MANIFEST_JSON'&&error.line===2&&error.column===3);
  const recordPath=path.join(workspace,'records/step.json');
  await writeFile(recordPath,JSON.stringify(JSON.stringify(record)));
  await preflightCaptures(workspace,manifest.captures);
  await writeFile(recordPath,JSON.stringify('{\n  broken: true\n}'));
  await assert.rejects(preflightCaptures(workspace,manifest.captures),error=>error.code==='INVALID_CAPTURE_JSON'&&error.file===recordPath&&error.line===2&&error.column===3);
}));

test('preflight rejects missing inputs, invalid records, truncated PNGs, and wrong dimensions',async()=>fixture(async(workspace,manifest)=>{
  const recordPath=path.join(workspace,'records/step.json'),imagePath=path.join(workspace,'screens/step.png');
  await rm(recordPath);
  await assert.rejects(preflightCaptures(workspace,manifest.captures),error=>error.code==='MISSING_CAPTURE_INPUT');
  await writeFile(recordPath,JSON.stringify({...record,capture_contract:'wrong'}));
  await assert.rejects(preflightCaptures(workspace,manifest.captures),error=>error.code==='INVALID_CAPTURE_RECORD');
  await writeFile(recordPath,JSON.stringify(record));await writeFile(imagePath,Buffer.alloc(4));
  await assert.rejects(preflightCaptures(workspace,manifest.captures),error=>error.code==='INVALID_CAPTURE_PNG');
  const png=pngFixture();png.writeUInt32BE(10,16);await writeFile(imagePath,png);
  await assert.rejects(preflightCaptures(workspace,manifest.captures),error=>error.code==='INVALID_CAPTURE_PNG');
  await assert.rejects(preflightCaptures(workspace,[{...manifest.captures[0],record:'../escape.json'}]),error=>error.code==='INVALID_CAPTURE_PATH');
}));

test('input links, output directory links, manifest links, and directory outputs are rejected',async()=>fixture(async(workspace,manifest)=>{
  const recordPath=path.join(workspace,'records/step.json');
  await rm(recordPath);await symlink(path.join(workspace,'captures.json'),recordPath);
  await assert.rejects(preflightCaptures(workspace,manifest.captures),error=>error.code==='INVALID_CAPTURE_PATH');
  await rm(recordPath);await writeFile(recordPath,JSON.stringify(record));
  await symlink(path.join(workspace,'screens'),path.join(workspace,'rendered'));
  await assert.rejects(preflightCaptures(workspace,manifest.captures),error=>error.code==='INVALID_CAPTURE_PATH');
  await rm(path.join(workspace,'rendered'));await mkdir(path.join(workspace,'rendered/step.svg'),{recursive:true});
  await assert.rejects(preflightCaptures(workspace,manifest.captures),error=>error.code==='INVALID_CAPTURE_PATH');
  const manifestPath=path.join(workspace,'captures.json');await rm(manifestPath);await symlink(recordPath,manifestPath);
  await assert.rejects(buildCaptures(workspace,manifestPath,{manifest}),error=>error.code==='INVALID_CAPTURE_PATH');
}));

test('manifest roots and capture aliases fail before modifying inputs',async()=>fixture(async(workspace,manifest)=>{
  await assert.rejects(buildCaptures(workspace,'records/nested.json',{manifest}),error=>error.code==='INVALID_CAPTURE_PATH');
  await assert.rejects(buildCaptures(workspace,'screens/step.png',{manifest}),error=>error.code==='INVALID_CAPTURE_PATH');
  await assert.rejects(buildCaptures(workspace,'step.png',{manifest:{...manifest,captures:[{...manifest.captures[0],screenshot:'step.png'}]}}),error=>error.code==='INVALID_CAPTURE_PATH');
  assert.deepEqual(await readCaptureManifest(path.join(workspace,'captures.json')),manifest);
}));

test('standalone package copy builds without the backend from another cwd and cleans only declared inputs',async()=>fixture(async(workspace,manifest)=>{
  const copy=path.join(workspace,'standalone package');
  await cp(packageDir,copy,{recursive:true,filter:source=>!path.relative(packageDir,source).split(path.sep).includes('test')});
  await mkdir(path.join(workspace,'output'),{recursive:true});await writeFile(path.join(workspace,'output/unrelated.png'),'keep');
  const script='const {buildCaptures}=await import(process.argv[1]); console.log(await buildCaptures(process.argv[2],"captures.json"));';
  const result=await exec(process.execPath,['--input-type=module','-e',script,pathToFileURL(path.join(copy,'index.js')).href,workspace],{cwd:tmpdir()});
  assert.equal(result.stdout.trim(),'1');
  assert.match(await readFile(path.join(workspace,'rendered/step.svg'),'utf8'),/<svg/);
  for(const file of ['captures.json','records/step.json','screens/step.png'])await assert.rejects(access(path.join(workspace,file)));
  assert.equal(await readFile(path.join(workspace,'output/unrelated.png'),'utf8'),'keep');
  assert.ok((await lstat(path.join(workspace,'records'))).isDirectory());
}));

test('Python builder errors remain correctable and repair inputs survive',async()=>fixture(async(workspace,manifest)=>{
  manifest.captures[0].annotation={mode:'spotlight',title:'Target',text:'Target'};
  await writeFile(path.join(workspace,'records/step.json'),JSON.stringify({...record,target:{selector:'#target',bbox:{x:0,y:0,width:-1,height:20}}}));
  await assert.rejects(buildCaptures(workspace,'captures.json',{manifest,keepIntermediates:true}),error=>error instanceof CaptureError&&error.correctable&&error.code==='TARGET_OUTSIDE_VIEWPORT');
  await access(path.join(workspace,'records/step.json'));await access(path.join(workspace,'captures.json'));
  await assert.rejects(access(path.join(workspace,'rendered/step.svg')));
}));

test('missing Python is an infrastructure error and leaves repair inputs untouched',async()=>fixture(async(workspace)=>{
  const script='const {buildCaptures}=await import(process.argv[1]);try{await buildCaptures(process.argv[2],"captures.json");process.exitCode=1;}catch(error){console.log(JSON.stringify({code:error.code,correctable:error.correctable}));}';
  const result=await exec(process.execPath,['--input-type=module','-e',script,pathToFileURL(path.join(packageDir,'index.js')).href,workspace],{cwd:tmpdir(),env:{...process.env,PATH:'/nonexistent-python-path'}});
  assert.deepEqual(JSON.parse(result.stdout),{code:'ENOENT',correctable:false});
  await access(path.join(workspace,'records/step.json'));
}));

test('malformed Python diagnostics reject as a process failure without crashing Node',async()=>fixture(async(workspace,manifest)=>{
  const copy=path.join(workspace,'broken runtime');
  await cp(packageDir,copy,{recursive:true,filter:source=>!path.relative(packageDir,source).split(path.sep).includes('test')});
  await writeFile(path.join(copy,'build_screenshot_capture.py'),'import sys\nsys.stderr.write("CAPTURE_ERROR {broken-json}\\n")\nsys.exit(1)\n');
  const runtime=await import(pathToFileURL(path.join(copy,'index.js')).href);
  await assert.rejects(runtime.buildCaptures(workspace,'captures.json',{manifest}),error=>error.code==='ANNOTATION_PROCESS_FAILED'&&error.correctable===false);
  await access(path.join(workspace,'records/step.json'));
}));
