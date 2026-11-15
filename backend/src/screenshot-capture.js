import { spawn } from 'node:child_process';
import { readFile, readdir, rm, lstat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { repo } from './config.js';

const packageDir=path.join(repo,'packages/screenshot-capture-system');
const manifestName='.capture-manifest.json';
const imageNamePattern=/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.svg$/;
const imageReferencePattern=/\/images\/article\/([a-z0-9][a-z0-9-]*)\/([a-zA-Z0-9][a-zA-Z0-9._-]*\.svg)/g;

function validateCaptureManifest(manifest, slug, guide) {
  if(!manifest||manifest.schema_version!==1||manifest.viewport?.width!==1600||manifest.viewport?.height!==900||!Array.isArray(manifest.captures)) throw Error('Screenshot capture manifest must use schema version 1 and a 1600x900 viewport.');
  if(manifest.captures.length<1||manifest.captures.length>40) throw Error('Screenshot capture manifest must contain between 1 and 40 captures.');
  const referenced=new Set();
  for(const match of guide.matchAll(imageReferencePattern)) if(match[1]===slug) referenced.add(match[2]);
  const outputs=new Set(), rawPaths=new Set();
  for(const item of manifest.captures) {
    if(!item||typeof item!=='object'||typeof item.record!=='string'||typeof item.screenshot!=='string'||typeof item.output!=='string') throw Error('Every screenshot capture needs record, screenshot, and output paths.');
    if(!/^\.capture-tmp\/records\/[a-zA-Z0-9][a-zA-Z0-9._-]*\.json$/.test(item.record)||!/^\.capture-tmp\/screenshots\/[a-zA-Z0-9][a-zA-Z0-9._-]*\.png$/.test(item.screenshot)) throw Error('Screenshot records and PNGs must be stored under .capture-tmp/.');
    const expectedPrefix=`output/${slug}/images/`;
    if(!item.output.startsWith(expectedPrefix)||!imageNamePattern.test(item.output.slice(expectedPrefix.length))) throw Error(`Screenshot output must be an SVG under ${expectedPrefix}.`);
    if(outputs.has(item.output)||rawPaths.has(item.record)||rawPaths.has(item.screenshot)) throw Error('Screenshot capture manifest contains duplicate paths.');
    outputs.add(item.output);rawPaths.add(item.record);rawPaths.add(item.screenshot);
    const annotation=item.annotation;
    if(!annotation||!['auto','spotlight','arrow','none'].includes(annotation.mode)||((annotation.mode!=='none')&&(![annotation.title,annotation.text].every(value=>typeof value==='string'&&value.trim())))) throw Error('Screenshot annotations need a supported mode and descriptive title/text, or mode none.');
  }
  const outputNames=new Set([...outputs].map(file=>file.slice(`output/${slug}/images/`.length)));
  for(const image of referenced) if(!outputNames.has(image)) throw Error(`Guide references an SVG without a capture: ${image}`);
  return {count:referenced.size,captures:manifest.captures.filter(item=>referenced.has(item.output.slice(`output/${slug}/images/`.length)))};
}

async function runBuilder(manifestPath, cwd) {
  const builder=path.join(packageDir,'build_screenshot_capture.py');
  const env={PATH:process.env.PATH||'/usr/bin:/bin',LANG:'C.UTF-8',LC_ALL:'C.UTF-8'};
  await new Promise((resolve,reject)=>{
    const child=spawn('python3',[builder,manifestPath],{cwd,env,stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='';
    child.stdout.on('data',chunk=>{stdout=(stdout+chunk.toString()).slice(-4000);});
    child.stderr.on('data',chunk=>{stderr=(stderr+chunk.toString()).slice(-4000);});
    child.on('error',reject);
    child.on('close',code=>code===0?resolve():reject(Error(`Screenshot annotation failed${stderr?`: ${stderr.trim()}`:stdout?`: ${stdout.trim()}`:''}`)));
  });
}

async function clearCandidateImages(imagesDir) {
  let entries=[];try{const info=await lstat(imagesDir);if(info.isSymbolicLink()||!info.isDirectory())throw Error('Candidate images path must be a real directory.');entries=await readdir(imagesDir,{withFileTypes:true});}catch(e){if(e.code==='ENOENT')return;throw e;}
  for(const entry of entries) {
    const target=path.join(imagesDir,entry.name);
    if(entry.isDirectory()&&!entry.isSymbolicLink()) await rm(target,{recursive:true,force:true});
    else if(entry.isFile()||entry.isSymbolicLink()) await rm(target,{force:true});
  }
}

export async function buildScreenshotCaptures(workspace, slug) {
  if(!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw Error('Screenshot output slug is invalid.');
  const tempDir=path.join(workspace,'.capture-tmp');
  const manifestPath=path.join(workspace,manifestName);
  const outputDir=path.join(workspace,'output',slug);
  const imagesDir=path.join(outputDir,'images');
  const guidePath=path.join(outputDir,'guide.mdx');
  let count=0, completed=false;
  try {
    const outputInfo=await lstat(outputDir),guideInfo=await lstat(guidePath);
    if(outputInfo.isSymbolicLink()||!outputInfo.isDirectory()||guideInfo.isSymbolicLink()||!guideInfo.isFile()) throw Error('Guide output must use a real directory and guide.mdx file.');
    const guide=await readFile(guidePath,'utf8');
    let manifest;
    try{manifest=JSON.parse(await readFile(manifestPath,'utf8'));}
    catch(e){if(e.code==='ENOENT'){if([...guide.matchAll(imageReferencePattern)].some(match=>match[1]===slug)) throw Error('Guide references screenshots, but Codex did not provide a capture manifest.');await clearCandidateImages(imagesDir);completed=true;return 0;}throw Error(`Invalid screenshot capture manifest JSON: ${e.message}`);}
    const selected=validateCaptureManifest(manifest,slug,guide);count=selected.count;
    if(!selected.captures.length){await clearCandidateImages(imagesDir);completed=true;return 0;}
    manifest.captures=selected.captures;
    await writeFile(manifestPath,JSON.stringify(manifest,null,2));
    await clearCandidateImages(imagesDir);
    await runBuilder(manifestPath,workspace);
    const entries=await readdir(imagesDir,{withFileTypes:true});
    for(const entry of entries) if(!entry.isFile()||!imageNamePattern.test(entry.name)) throw Error('Screenshot builder produced an unexpected candidate image.');
    completed=true;
    return count;
  } finally {
    if(!completed) await rm(imagesDir,{recursive:true,force:true});
    await rm(tempDir,{recursive:true,force:true});
    await rm(manifestPath,{force:true});
  }
}

