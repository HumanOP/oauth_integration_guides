import { readFile, readdir, rm, lstat } from 'node:fs/promises';
import path from 'node:path';
import { buildCaptures, readCaptureManifest, validateCaptureManifest } from '../../packages/screenshot-capture-system/index.js';
import { candidateError } from './candidate-review.js';
import { readGuideSteps, readSetupPlan } from './guide-layout.js';
import { readResearchEvidence } from './research-coverage.js';

const manifestName = '.capture-manifest.json';
export const guideSvgFilenamePattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,250}\.svg$/;
const imageReferencePattern = /\/images\/article\/([a-z0-9][a-z0-9-]*)\/([a-zA-Z0-9][a-zA-Z0-9._-]*\.svg)/g;

// The package owns capture format validation. This adapter enforces guide-job policy.
async function selectGuideCaptures(manifest, slug, guide, workspace) {
  validateCaptureManifest(manifest);
  if (manifest.captures.length > 40) throw Error('Screenshot capture manifest must contain between 1 and 40 captures.');
  const prefix = `output/${slug}/images/`;
  for (const item of manifest.captures) {
    if ((item.kind !== 'external' && !/^\.capture-tmp\/records\/[a-zA-Z0-9][a-zA-Z0-9._-]*\.json$/.test(item.record)) ||
        !/^\.capture-tmp\/screenshots\/[a-zA-Z0-9][a-zA-Z0-9._-]*\.png$/.test(item.screenshot)) {
      throw Error('Screenshot records and PNGs must be stored under .capture-tmp/.');
    }
    if (!item.output.startsWith(prefix) || !guideSvgFilenamePattern.test(item.output.slice(prefix.length))) {
      throw Error(`Screenshot output must be under ${prefix} with a single SVG filename of at most 255 characters.`);
    }
  }
  const referenced = new Set([...guide.matchAll(imageReferencePattern)].filter(match => match[1] === slug).map(match => match[2]));
  const outputs = new Set(manifest.captures.map(item => item.output.slice(prefix.length)));
  for (const image of referenced) if (!outputs.has(image)) throw Error(`Guide references an SVG without a capture: ${image}`);
  const captures = manifest.captures.filter(item => referenced.has(item.output.slice(prefix.length)));
  if (captures.some(item => item.kind === 'external') || /\bsourceKind\s*=/.test(guide)) {
    await validateExternalMappings(captures, slug, guide, workspace);
  }
  return captures;
}

async function validateExternalMappings(captures, slug, guide, workspace) {
  const { steps, screenshots } = readGuideSteps(guide.replace(/^---\s*\r?\n[\s\S]*?\r?\n---\s*\r?\n/, ''));
  const external = captures.filter(item => item.kind === 'external');
  const prefix = `/images/article/${slug}/`;
  const entries = new Map(external.map(item => [prefix + path.posix.basename(item.output), item]));
  const fail = (rule, target, expected) => {
    throw candidateError(expected, { code: rule, issues: [{ rule, target, expected }] });
  };
  for (const { src, sourceKind } of screenshots) {
    if ((sourceKind === 'external') !== entries.has(src)) {
      fail('EXTERNAL_IMAGE_KIND_MISMATCH', src, 'Match each external GuideImage to an external capture manifest entry using its exact src.');
    }
  }
  if (!external.length) return;

  const { evidence } = await readResearchEvidence(workspace);
  const paths = readSetupPlan(guide)?.paths;
  const mappedStates = new Set();
  for (const [src, { provenance }] of entries) {
    const { routeId, stepId, stateId, attribution } = provenance;
    const route = Array.isArray(paths) ? paths.find(item => item?.id === routeId) : undefined;
    const step = steps.find(item => item.id === stepId && `#${item.sectionId}` === route?.link?.href);
    const matches = screenshots.filter(image => image.src === src);
    if (matches.length !== 1 || !step?.screenshots.includes(matches[0]) || matches[0].attribution !== attribution) {
      fail('EXTERNAL_IMAGE_STEP_MISMATCH', src, 'Place the external image once in the manifest route and step, with matching attribution.');
    }
    const evidenceRoute = evidence?.routes.filter(item => item?.id === routeId);
    const states = evidenceRoute?.length === 1 && Array.isArray(evidenceRoute[0].states)
      ? evidenceRoute[0].states.filter(item => item?.id === stateId)
      : [];
    const state = states[0];
    const key = `${routeId}/${stateId}`;
    if (states.length !== 1 || state.stepId !== stepId || state.asset !== undefined ||
        !(['documented', 'blocked'].includes(state.outcome) || (state.outcome === 'observed' && state.reason)) ||
        mappedStates.has(key)) {
      fail('EXTERNAL_IMAGE_STATE_MISMATCH', src, 'Link the external image to one unique state in that route and step without a live capture.');
    }
    mappedStates.add(key);
  }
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
    try { captures = await selectGuideCaptures(manifest, slug, guide, workspace); }
    catch (error) {
      throw candidateError(error.message, { file: error.file || manifestPath, code: error.code || 'INVALID_CAPTURE_MANIFEST', issues: error.issues });
    }
    await clearCandidateImages(imagesDir);
    if (!captures.length) { completed = true; return 0; }
    const count = await buildCaptures(workspace, manifestPath, { manifest: { ...manifest, captures }, keepIntermediates });
    const entries = await readdir(imagesDir, { withFileTypes: true });
    for (const entry of entries) if (!entry.isFile() || !guideSvgFilenamePattern.test(entry.name)) throw Error('Screenshot builder produced an unexpected candidate image.');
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
