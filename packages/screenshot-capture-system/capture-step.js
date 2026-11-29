import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const helper = await readFile(new URL('./capture_target.js', import.meta.url), 'utf8');
const width = 1600, height = 900;

export const captureStepTool = {
  name: 'capture_step',
  description: 'Save a measurement JSON and PNG for a named guide step on the current Playwright page. Use browser snapshots for navigation. Omit selector only for an unannotated guide image.',
  inputSchema: {
    type: 'object',
    properties: {
      step: { type: 'string', pattern: '^[a-z0-9][a-z0-9_-]{0,63}$' },
      selector: { type: 'string', minLength: 1, maxLength: 500, description: 'Playwright selector matching one visible annotation target.' },
      label: { type: 'string', maxLength: 160 },
      redactSelectors: {
        type: 'array', maxItems: 20, uniqueItems: true,
        items: { type: 'string', minLength: 1, maxLength: 500 },
        description: 'Selectors for visible sensitive elements to mask in the PNG. Each must match exactly one element.',
      },
    },
    required: ['step'],
    additionalProperties: false,
  },
};

function captureCode(selector, label, redactSelectors) {
  const evaluate = helper
    .replace(/"__(TARGET_SELECTOR|TARGET_LABEL)__"/g, (_, key) => JSON.stringify(key === 'TARGET_SELECTOR' ? selector : label));
  return `async page => {
    async function atStage(stage, operation) {
      try { return await operation(); }
      catch (error) { throw Error('capture-stage=' + stage + ' ' + error.message); }
    }
    const url = new URL(page.url());
    if (!['http:', 'https:'].includes(url.protocol)) throw Error('Open the guide page before capturing.');
    await page.setViewportSize({ width: ${width}, height: ${height} });
    const selector = ${JSON.stringify(selector)};
    const measure = async () => {
      if (!selector) return page.evaluate(${JSON.stringify(`(${evaluate})()`)});
      const target = page.locator(selector);
      await atStage('locate', () => target.waitFor({ state: 'visible', timeout: 5000 }));
      await atStage('scroll', () => target.scrollIntoViewIfNeeded({ timeout: 5000 }));
      return atStage('measure', () => target.evaluate(${evaluate}, undefined, { timeout: 5000 }));
    };
    const record = await measure();
    const masks = ${JSON.stringify(redactSelectors)}.map(selector => page.locator(selector));
    const verifyMasks = async () => {
      for (const mask of masks) {
        const count = await mask.count();
        if (count !== 1) throw Error('CAPTURE_REDACTION_UNAVAILABLE mask-result=' + (count ? 'multiple-matches' : 'no-match'));
        if (!await mask.isVisible()) throw Error('CAPTURE_REDACTION_UNAVAILABLE mask-result=hidden');
      }
    };
    await atStage('mask-before', verifyMasks);
    const png = await atStage('screenshot', () => page.screenshot({ scale: 'css', timeout: 8000, mask: masks, maskColor: '#151515' }));
    await atStage('mask-after', verifyMasks);
    if (page.url() !== url.href) throw Error('Page changed during capture; inspect the current page before retrying.');
    if (masks.length) {
      record.title = '';
      // A measured control label can contain text from the masked element.
      if (record.target) record.target.label = ${JSON.stringify(label || 'Highlighted control')};
    }
    record.url = url.origin + url.pathname;
    return { record, png: png.toString('base64') };
  }`;
}

async function realDirectory(dir) {
  await mkdir(dir, { recursive: true });
  const info = await lstat(dir);
  if (!info.isDirectory() || info.isSymbolicLink()) throw Error('Capture directory must be a real directory.');
}

async function savePair(workspace, step, record, png) {
  const temp = path.join(workspace, '.capture-tmp');
  const records = path.join(temp, 'records'), screenshots = path.join(temp, 'screenshots');
  for (const dir of [temp, records, screenshots]) await realDirectory(dir);

  const files = [
    [path.join(records, `${step}.json`), JSON.stringify(record)],
    [path.join(screenshots, `${step}.png`), png],
  ];
  const stage = await mkdtemp(path.join(temp, '.pair-'));
  const backedUp = [], installed = [];
  try {
    for (const [i, [dest, data]] of files.entries()) {
      await writeFile(path.join(stage, `new-${i}`), data, { mode: 0o600 });
      const info = await lstat(dest).catch(error => { if (error.code !== 'ENOENT') throw error; });
      if (info && (!info.isFile() || info.isSymbolicLink())) throw Error('Capture destination must be a regular file.');
    }
    for (const [i, [dest]] of files.entries()) {
      const backup = path.join(stage, `old-${i}`);
      try { await rename(dest, backup); backedUp.push([backup, dest]); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      await rename(path.join(stage, `new-${i}`), dest);
      installed.push(dest);
    }
  } catch (error) {
    for (const dest of installed) await rm(dest, { force: true });
    for (const [backup, dest] of backedUp) await rename(backup, dest);
    throw error;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

export async function captureStep(workspace, args, callPlaywright) {
  const { step, selector = '', label = '', redactSelectors = [] } = args ?? {};
  if (typeof step !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(step) ||
      typeof selector !== 'string' || selector.length > 500 || !(args?.selector === undefined || selector.trim()) ||
      typeof label !== 'string' || label.length > 160 ||
      !Array.isArray(redactSelectors) || redactSelectors.length > 20 ||
      new Set(redactSelectors).size !== redactSelectors.length ||
      redactSelectors.some(value => typeof value !== 'string' || !value.trim() || value.length > 500) ||
      Object.keys(args).some(key => !['step','selector','label','redactSelectors'].includes(key))) {
    throw Error('INVALID_CAPTURE_INPUT: Supply a valid step ID and optional target, label and redaction selectors.');
  }
  const result = await callPlaywright('browser_run_code_unsafe', { code: captureCode(selector, label, redactSelectors) });
  const entries = result.content ?? [];
  const failure = entries.find(item => item.type === 'text' && /^\s*(?:###\s+Error\b|Error:)/i.test(item.text));
  if (result.isError || failure) {
    const message = (failure?.text ?? entries.find(item => item.type === 'text')?.text ?? '').slice(0, 2000);
    const reason = /CAPTURE_REDACTION_UNAVAILABLE/.test(message) ? 'CAPTURE_REDACTION_UNAVAILABLE: Each redaction selector must match one visible element.'
      : /Invalid target selector|not a valid selector|error while parsing (?:css )?selector|unknown engine.*selector|unexpected token.*selector/i.test(message) ? 'CAPTURE_TARGET_SELECTOR_INVALID: Choose a valid selector for one visible target.'
      : /strict mode|multiple elements/i.test(message) ? 'CAPTURE_TARGET_AMBIGUOUS: Use a unique selector.'
      : /waitFor|scrollIntoViewIfNeeded|not visibly present|found 0/i.test(message) ? 'CAPTURE_TARGET_UNAVAILABLE: Inspect the current page and choose a visible target.'
      : /Page changed during capture/.test(message) ? 'CAPTURE_PAGE_CHANGED: Inspect the current page before retrying.'
      : 'CAPTURE_BROWSER_FAILED: Playwright could not capture the current page.';
    const stage = message.match(/\bcapture-stage=(?:locate|scroll|measure|mask-before|mask-after|screenshot)\b/)?.[0];
    const mask = message.match(/\bmask-result=(?:no-match|multiple-matches|hidden)\b/)?.[0];
    throw Error([reason,stage,mask].filter(Boolean).join(' '));
  }

  let pair;
  for (const entry of entries) {
    if (entry.type !== 'text' || typeof entry.text !== 'string') continue;
    try {
      const body = entry.text.replace(/^### Result\r?\n/, '').split(/^### /m, 1)[0];
      const value = JSON.parse(body.trim());
      if (typeof value?.png === 'string' && value.record) { pair = value; break; }
    } catch { /* Browser tool metadata can appear in separate text sections. */ }
  }
  const png = Buffer.from(pair?.png ?? '', 'base64');
  const record = pair?.record;
  if (record?.capture_contract !== 'screenshot-v1' || record.viewport?.width !== width || record.viewport?.height !== height ||
      png.length < 24 || png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || png.toString('ascii', 12, 16) !== 'IHDR' ||
      png.readUInt32BE(16) !== width || png.readUInt32BE(20) !== height) {
    throw Error('INVALID_CAPTURE_OUTPUT: Playwright did not return a valid measurement and 1600 × 900 PNG.');
  }
  await savePair(workspace, step, record, png);
  return { record: `.capture-tmp/records/${step}.json`, screenshot: `.capture-tmp/screenshots/${step}.png` };
}
