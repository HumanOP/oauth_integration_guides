import { readFile, readdir, rm, lstat } from 'node:fs/promises';
import path from 'node:path';
import { buildCaptures, readCaptureManifest, validateCaptureManifest } from '../../packages/screenshot-capture-system/index.js';
import { candidateError } from './candidate-review.js';

const manifestName = '.capture-manifest.json';
const imageNamePattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]*\.svg$/;
const imageReferencePattern = /\/images\/article\/([a-z0-9][a-z0-9-]*)\/([a-zA-Z0-9][a-zA-Z0-9._-]*\.svg)/g;

// The package owns capture format validation. This adapter enforces guide-job policy.
function selectGuideCaptures(manifest, slug, guide) {
  validateCaptureManifest(manifest);
  if (manifest.captures.length > 40) throw Error('Screenshot capture manifest must contain between 1 and 40 captures.');
  const prefix = `output/${slug}/images/`;
  for (const item of manifest.captures) {
    if (!/^\.capture-tmp\/records\/[a-zA-Z0-9][a-zA-Z0-9._-]*\.json$/.test(item.record) ||
        !/^\.capture-tmp\/screenshots\/[a-zA-Z0-9][a-zA-Z0-9._-]*\.png$/.test(item.screenshot)) {
      throw Error('Screenshot records and PNGs must be stored under .capture-tmp/.');
    }
    if (!item.output.startsWith(prefix) || !imageNamePattern.test(item.output.slice(prefix.length))) {
      throw Error(`Screenshot output must be an SVG under ${prefix}.`);
    }
  }
  const referenced = new Set([...guide.matchAll(imageReferencePattern)].filter(match => match[1] === slug).map(match => match[2]));
  const outputs = new Set(manifest.captures.map(item => item.output.slice(prefix.length)));
  for (const image of referenced) if (!outputs.has(image)) throw Error(`Guide references an SVG without a capture: ${image}`);
  return manifest.captures.filter(item => referenced.has(item.output.slice(prefix.length)));
}

async function clearCandidateImages(imagesDir) {
  let entries=[];try{const info=await lstat(imagesDir);if(info.isSymbolicLink()||!info.isDirectory())throw Error('Candidate images path must be a real directory.');entries=await readdir(imagesDir,{withFileTypes:true});}catch(e){if(e.code==='ENOENT')return;throw e;}
  for(const entry of entries) {
    const target=path.join(imagesDir,entry.name);
    if(entry.isDirectory()&&!entry.isSymbolicLink()) await rm(target,{recursive:true,force:true});
    else if(entry.isFile()||entry.isSymbolicLink()) await rm(target,{force:true});
  }
}

/** Adapt guide image references and job cleanup policy to the reusable capture package. */
export async function buildScreenshotCaptures(workspace, slug, { keepIntermediates = false } = {}) {
  workspace = path.resolve(workspace);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw Error('Screenshot output slug is invalid.');
  const tempDir = path.join(workspace, '.capture-tmp');
  const manifestPath = path.join(workspace, manifestName);
  const outputDir = path.join(workspace, 'output', slug);
  const imagesDir = path.join(outputDir, 'images');
  const guidePath = path.join(outputDir, 'guide.mdx');
  let completed = false, safeOutput = false;
  try {
    const outputRootInfo = await lstat(path.join(workspace, 'output')), outputInfo = await lstat(outputDir);
    if (outputRootInfo.isSymbolicLink() || !outputRootInfo.isDirectory() || outputInfo.isSymbolicLink() || !outputInfo.isDirectory()) {
      throw Error('Guide output must use a real directory and guide.mdx file.');
    }
    safeOutput = true;
    const guideInfo = await lstat(guidePath);
    if (guideInfo.isSymbolicLink() || !guideInfo.isFile()) {
      throw Error('Guide output must use a real directory and guide.mdx file.');
    }
    const guide = await readFile(guidePath, 'utf8');
    let manifest;
    try { manifest = await readCaptureManifest(manifestPath); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      if ([...guide.matchAll(imageReferencePattern)].some(match => match[1] === slug)) {
        throw candidateError('Guide references screenshots, but Codex did not provide a capture manifest.', { file: manifestPath, code: 'MISSING_CAPTURE_MANIFEST' });
      }
      await clearCandidateImages(imagesDir);
      completed = true;
      return 0;
    }
    let captures;
    try { captures = selectGuideCaptures(manifest, slug, guide); }
    catch (error) {
      throw candidateError(error.message, { file: error.file || manifestPath, code: error.code || 'INVALID_CAPTURE_MANIFEST' });
    }
    await clearCandidateImages(imagesDir);
    if (!captures.length) { completed = true; return 0; }
    const count = await buildCaptures(workspace, manifestPath, { manifest: { ...manifest, captures }, keepIntermediates });
    const entries = await readdir(imagesDir, { withFileTypes: true });
    for (const entry of entries) if (!entry.isFile() || !imageNamePattern.test(entry.name)) throw Error('Screenshot builder produced an unexpected candidate image.');
    completed = true;
    return count;
  } finally {
    if (!completed && safeOutput) await rm(imagesDir, { recursive: true, force: true });
    if (!keepIntermediates) {
      await rm(tempDir, { recursive: true, force: true });
      await rm(manifestPath, { force: true });
    }
  }
}
