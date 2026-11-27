import { spawn } from 'node:child_process';
import { lstat, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const builder = fileURLToPath(new URL('./build_screenshot_capture.py', import.meta.url));
const packageDir = path.dirname(builder);
const viewport = { width: 1600, height: 900 };
const modes = new Set(['auto', 'spotlight', 'arrow', 'none']);
const MAX_PNG_BYTES = 20 * 1024 * 1024;
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,254}$/;

export class CaptureError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'CaptureError';
    Object.assign(this, { correctable: true, code: 'INVALID_CAPTURE_DATA', ...details });
  }
}

function jsonLocation(error, source) {
  const position = error.message.match(/position (\d+)/)?.[1];
  if (position === undefined) return {};
  const lines = source.slice(0, Number(position)).split('\n');
  return { line: lines.length, column: lines.at(-1).length + 1 };
}

function validateRelativePath(name, extension) {
  if (typeof name !== 'string' || !name || name.includes('\\') || name.includes('\0') ||
      path.isAbsolute(name) || path.win32.isAbsolute(name) ||
      name.split('/').some(part => !part || part === '.' || part === '..') ||
      !name.endsWith(extension)) {
    throw new CaptureError(`Capture path must be relative to the workspace and end in ${extension}.`, { file: name, code: 'INVALID_CAPTURE_PATH' });
  }
}

// Missing output ancestors are allowed; existing links are never followed.
async function checkPath(workspace, name, { output = false } = {}) {
  const root = path.resolve(workspace);
  const file = path.resolve(root, name);
  const relative = path.relative(root, file);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new CaptureError('Capture path must stay inside the workspace.', { file, code: 'INVALID_CAPTURE_PATH' });
  }
  const parts = relative.split(path.sep);
  let current = root;
  for (let i = 0; i < parts.length; i++) {
    current = path.join(current, parts[i]);
    let info;
    try { info = await lstat(current); }
    catch (error) {
      if (error.code === 'ENOENT' && output) return file;
      if (error.code === 'ENOENT') throw new CaptureError(`Missing capture input: ${relative}`, { file, code: 'MISSING_CAPTURE_INPUT' });
      throw error;
    }
    if (info.isSymbolicLink() || (i < parts.length - 1 ? !info.isDirectory() : !info.isFile())) {
      throw new CaptureError('Capture paths must use real directories and regular files.', { file, code: 'INVALID_CAPTURE_PATH' });
    }
  }
  return file;
}

/** Read a manifest without assuming guide names or output directory conventions. */
export async function readCaptureManifest(manifestPath) {
  const info = await lstat(manifestPath);
  if (info.isSymbolicLink() || !info.isFile()) throw new CaptureError('Capture manifest must be a regular file.', { file: manifestPath, code: 'INVALID_CAPTURE_PATH' });
  const source = await readFile(manifestPath, 'utf8');
  try { return JSON.parse(source); }
  catch (error) {
    throw new CaptureError('Invalid screenshot capture manifest JSON.', { file: manifestPath, code: 'INVALID_MANIFEST_JSON', ...jsonLocation(error, source) });
  }
}

/** Validate the screenshot-v1 format; guide/job limits belong to the caller. */
export function validateCaptureManifest(manifest, { allowEmpty = false } = {}) {
  const fail = (message, field) => {
    const code = 'INVALID_CAPTURE_MANIFEST';
    throw new CaptureError(message, { code, issues: field ? [{ rule: code, target: field, expected: message }] : undefined });
  };
  if (manifest?.schema_version !== 1) fail('Set schema_version to 1.', 'schema_version');
  if (manifest.viewport?.width !== viewport.width || manifest.viewport?.height !== viewport.height) {
    fail('Set the viewport to 1600×900.', 'viewport');
  }
  if (!Array.isArray(manifest.captures) || (!allowEmpty && !manifest.captures.length)) {
    fail(allowEmpty ? 'Set captures to an array.' : 'Set captures to an array with at least one capture.', 'captures');
  }
  const paths = new Set();
  for (const item of manifest.captures) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail('Every screenshot capture needs screenshot and output paths.');
    const external = item.kind === 'external';
    if (external && ('record' in item || 'target' in item)) fail('External captures cannot include a record or target.');
    if (!external && item.kind !== undefined) fail('Capture kind must be external when specified.');
    for (const [key, extension] of [...(external ? [] : [['record', '.json']]), ['screenshot', '.png'], ['output', '.svg']]) {
      validateRelativePath(item[key], extension);
      if (paths.has(item[key])) fail('Screenshot capture manifest contains duplicate paths.');
      paths.add(item[key]);
    }
    const annotation = item.annotation;
    if (external) {
      if (!annotation || annotation.mode !== 'callout' ||
          ![annotation.title, annotation.text].every(value => typeof value === 'string' && value.trim() && value.length <= 500)) {
        fail('External capture annotations need mode callout and descriptive title/text (up to 500 characters each).');
      }
      if (Object.keys(annotation).some(key => !['mode','title','text'].includes(key))) fail('External annotations contain unsupported fields.');
      const provenance = item.provenance;
      const id = value => typeof value === 'string' && idPattern.test(value);
      const validDate = value => {
        if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
        const date = new Date(`${value}T00:00:00Z`);
        return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
      };
      const url = value => {
        if (typeof value !== 'string' || value.length > 2048) return false;
        try {
          const parsed = new URL(value), host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
          const ipv4 = host.split('.').map(Number);
          const localV4 = ipv4.length === 4 && ipv4.every(n => Number.isInteger(n) && n >= 0 && n <= 255) &&
            (ipv4[0] === 10 || ipv4[0] === 127 || ipv4[0] === 0 || (ipv4[0] === 169 && ipv4[1] === 254) ||
             (ipv4[0] === 172 && ipv4[1] >= 16 && ipv4[1] <= 31) || (ipv4[0] === 192 && ipv4[1] === 168));
          const localV6 = host === '::1' || host === '::' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:');
          const secretKey = /(^|[-_])(token|secret|password|passwd|session|cookie|auth|authorization|signature|sig|credential|jwt)([-_]|$)/i;
          return parsed.protocol === 'https:' && !parsed.username && !parsed.password && host && host !== 'localhost' && !host.endsWith('.localhost') && !host.endsWith('.local') && !localV4 && !localV6 &&
            ![...parsed.searchParams.keys()].some(key => secretKey.test(key) || /^x-amz-(credential|signature|security-token)$/i.test(key));
        }
        catch { return false; }
      };
      if (!provenance || typeof provenance !== 'object' || Array.isArray(provenance) ||
          !id(provenance.routeId) || !id(provenance.stepId) || !id(provenance.stateId) ||
          !url(provenance.sourcePageUrl) || !url(provenance.directImageUrl) ||
          !validDate(provenance.retrievedOn) ||
          (provenance.reuseBasis !== undefined &&
            (typeof provenance.reuseBasis !== 'string' || !provenance.reuseBasis.trim() || provenance.reuseBasis.length > 500)) ||
          (provenance.attribution !== undefined && (typeof provenance.attribution !== 'string' || provenance.attribution.length > 1000))) {
        fail('External capture provenance needs valid route, step, state, source/image URLs, and retrieval date. Optional credit and rights metadata must be valid when supplied.');
      }
      if (Object.keys(provenance).some(key => !['routeId','stepId','stateId','sourcePageUrl','directImageUrl','retrievedOn','reuseBasis','attribution'].includes(key))) fail('External provenance contains unsupported fields.');
    } else if (!annotation || !modes.has(annotation.mode) || (annotation.mode !== 'none' &&
        ![annotation.title, annotation.text].every(value => typeof value === 'string' && value.trim()))) {
      fail('Screenshot annotations need a supported mode and descriptive title/text, or mode none.');
    }
  }
  for (const name of paths) {
    if ([...paths].some(other => other !== name && other.startsWith(`${name}/`))) fail('A capture file cannot also be a parent directory of another capture file.');
  }
  return manifest;
}

export async function preflightCaptures(workspace, captures) {
  if (!Array.isArray(captures)) throw new CaptureError('Captures must be an array.', { code: 'INVALID_CAPTURE_MANIFEST' });
  for (const item of captures) {
    if (!item || typeof item !== 'object') throw new CaptureError('Capture must be an object.', { code: 'INVALID_CAPTURE_MANIFEST' });
    // Validate even direct callers; otherwise an escaping path could bypass the manifest check.
    const external = item.kind === 'external';
    for (const [key, extension] of [...(external ? [] : [['record', '.json']]), ['screenshot', '.png'], ['output', '.svg']]) validateRelativePath(item[key], extension);
    if (external) validateCaptureManifest({ schema_version: 1, viewport, captures: [item] });
    else {
      const recordPath = await checkPath(workspace, item.record);
      let source = await readFile(recordPath, 'utf8');
      let record;
      try {
        record = JSON.parse(source);
        if (typeof record === 'string') { source = record; record = JSON.parse(source); }
      } catch (error) {
        throw new CaptureError(`Invalid capture JSON: ${item.record}`, { file: recordPath, code: 'INVALID_CAPTURE_JSON', ...jsonLocation(error, source) });
      }
      if (record?.capture_contract !== 'screenshot-v1' || record.viewport?.width !== viewport.width || record.viewport?.height !== viewport.height) {
        throw new CaptureError(`Invalid capture record: ${item.record}`, { file: recordPath, code: 'INVALID_CAPTURE_RECORD' });
      }
    }
    const imagePath = await checkPath(workspace, item.screenshot);
    if (external && (await lstat(imagePath)).size > MAX_PNG_BYTES) {
      throw new CaptureError(`External capture PNG exceeds the 20 MiB safety limit: ${item.screenshot}`, { file: imagePath, code: 'INVALID_CAPTURE_PNG' });
    }
    const png = await readFile(imagePath);
    const pngWidth = png.length >= 24 ? png.readUInt32BE(16) : 0;
    const pngHeight = png.length >= 24 ? png.readUInt32BE(20) : 0;
    const dimensionsOkay = external
      ? pngWidth > 0 && pngHeight > 0 && pngWidth <= 8192 && pngHeight <= 8192 && pngWidth * pngHeight <= 40_000_000
      : pngWidth === viewport.width && pngHeight === viewport.height;
    if (png.length < (external ? 57 : 24) || (external && png.length > MAX_PNG_BYTES) || !png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
        png.toString('ascii', 12, 16) !== 'IHDR' || !dimensionsOkay) {
      throw new CaptureError(`Capture PNG must be a safe, bounded 1600x900 PNG: ${item.screenshot}`, { file: imagePath, code: 'INVALID_CAPTURE_PNG' });
    }
    await checkPath(workspace, item.output, { output: true });
  }
}

async function runBuilder(manifestPath, workspace) {
  const env = { PATH: process.env.PATH || '/usr/bin:/bin', LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' };
  await new Promise((resolve, reject) => {
    // JS owns cleanup of declared inputs; the Python CLI's broader cleanup is not used here.
    const child = spawn('python3', [builder, manifestPath, '--keep-intermediates'], { cwd: workspace, env, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-16000); });
    child.on('error', error => reject(Object.assign(error, { correctable: false })));
    child.on('close', code => {
      if (code === 0) return resolve();
      const report = stderr.split('\n').find(line => line.startsWith('CAPTURE_ERROR '));
      if (report) {
        try {
          const details = JSON.parse(report.slice('CAPTURE_ERROR '.length));
          if (typeof details.code === 'string' && typeof details.file === 'string') {
            return reject(new CaptureError(`Screenshot annotation failed: ${details.code} in ${details.file}`, details));
          }
        } catch { /* Malformed builder diagnostics remain a process failure. */ }
      }
      reject(new CaptureError('Screenshot annotation process failed; check the Python runtime and screenshot builder installation.', { code: 'ANNOTATION_PROCESS_FAILED', correctable: false }));
    });
  });
}

/** Build only the supplied captures. Paths resolve from the manifest's workspace root. */
export async function buildCaptures(workspace, manifestPath, { manifest, keepIntermediates = false } = {}) {
  workspace = path.resolve(workspace);
  manifestPath = path.resolve(workspace, manifestPath);
  const packageRelative = path.relative(packageDir, workspace);
  if (!packageRelative || (packageRelative !== '..' && !packageRelative.startsWith(`..${path.sep}`) && !path.isAbsolute(packageRelative))) {
    throw new CaptureError('Run captures must live outside the screenshot package.', { file: manifestPath, code: 'INVALID_CAPTURE_PATH' });
  }
  // The Python CLI resolves capture paths relative to the manifest's parent directory.
  if (path.dirname(manifestPath) !== workspace) throw new CaptureError('Capture manifest must be directly inside the workspace.', { file: manifestPath, code: 'INVALID_CAPTURE_PATH' });
  await checkPath(workspace, path.basename(manifestPath), { output: manifest !== undefined });
  manifest ??= await readCaptureManifest(manifestPath);
  validateCaptureManifest(manifest);
  const manifestName = path.basename(manifestPath);
  if (manifest.captures.some(item => [item.record,item.screenshot,item.output].filter(Boolean).some(name => name === manifestName || name.startsWith(`${manifestName}/`)))) {
    throw new CaptureError('Capture manifest cannot also be a capture input or output.', { file: manifestPath, code: 'INVALID_CAPTURE_PATH' });
  }
  await preflightCaptures(workspace, manifest.captures);
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
  try {
    await runBuilder(manifestPath, workspace);
    for (const item of manifest.captures) await checkPath(workspace, item.output);
  } catch (error) {
    for (const item of manifest.captures) await rm(path.join(workspace, item.output), { force: true });
    throw error;
  }
  if (!keepIntermediates) {
    for (const item of manifest.captures) {
      if (item.kind !== 'external') await rm(path.join(workspace, item.record), { force: true });
      await rm(path.join(workspace, item.screenshot), { force: true });
    }
    await rm(manifestPath, { force: true });
  }
  return manifest.captures.length;
}
