import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { preflightCandidate, reviewCandidate } from '../src/candidate-review.js';

const passingCoverage = { requiresReview: false, issues: [], counts: { captured: 0 } };

async function workspace(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'candidate-review-order-'));
  const output = path.join(root, 'output/example');
  await mkdir(path.join(output, 'images'), { recursive: true });
  await writeFile(path.join(output, 'guide.mdx'), 'Draft guide');
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function noImageExample(t) {
  const root = await workspace(t);
  const source = await readFile(new URL('./fixtures/example-guide.mdx', import.meta.url), 'utf8');
  const guide = source
    .replace(/^\s*<GuideImage\b[^\n]*\/>(?:\r?\n|$)/gm, '')
    .replace(/(<div slot="details">)\s*(<\/div>)/g, '$1<p>Supporting route detail.</p>$2');
  await writeFile(path.join(root, 'output/example/guide.mdx'), guide);
  return { root, guide };
}

const incompleteCoverage = () => ({
  requiresReview: true,
  issues: [{ code: 'EVIDENCE_HANDOFF_MISSING' }],
  counts: { captured: 0, blocked: 0 },
});

test('cold review runs deterministic preflight before evaluation and final verification after it', async t => {
  const root = await workspace(t);
  const stages = [];
  const result = await reviewCandidate(root, 'example', {
    preflight: async () => { stages.push('preflight'); return passingCoverage; },
    buildCaptures: async () => { stages.push('capture-build'); },
    makeWalkthrough: async () => { stages.push('walkthrough-build'); },
    evaluate: async () => { stages.push('evaluator'); return { overall: 'pass' }; },
    inspect: async () => { stages.push('final-verifier'); return { sha256: 'validated' }; },
    renderCandidate: async () => { stages.push('render'); },
  });

  assert.deepEqual(stages, ['preflight', 'capture-build', 'walkthrough-build', 'evaluator', 'final-verifier', 'render']);
  assert.equal(result.coldEvaluation.overall, 'pass');
});

test('text-only review does not invoke the cold evaluator', async t => {
  const root = await workspace(t);
  let evaluations = 0;
  await reviewCandidate(root, 'example', {
    textOnly: true,
    preflight: async () => passingCoverage,
    buildCaptures: async () => assert.fail('Text-only review must not build captures.'),
    makeWalkthrough: async () => assert.fail('Text-only review must not build a walkthrough.'),
    evaluate: async () => { evaluations++; },
    inspect: async () => ({ sha256: 'validated' }),
    renderCandidate: async () => {},
  });
  assert.equal(evaluations, 0);
});

test('cold evaluator receives deferred screenshot and evidence coverage findings', async t => {
  const { root } = await noImageExample(t);
  const stages = [];
  let receivedFindings;

  await assert.rejects(reviewCandidate(root, 'example', {
    preflight: preflightCandidate,
    assessCoverage: incompleteCoverage,
    buildCaptures: async () => { stages.push('capture-build'); },
    makeWalkthrough: async () => { stages.push('walkthrough-build'); },
    evaluate: async ({ deferredFindings }) => {
      stages.push('evaluator');
      receivedFindings = deferredFindings;
      throw Object.assign(new Error('Repair required.'), {
        correctable: true, stage: 'cold-evaluation', code: 'COLD_EVALUATION_REPAIR',
      });
    },
    inspect: async () => assert.fail('A repair decision must stop before final verification.'),
    renderCandidate: async () => assert.fail('A repair decision must stop before rendering.'),
  }), { code: 'COLD_EVALUATION_REPAIR' });

  assert.deepEqual(stages, ['capture-build', 'walkthrough-build', 'evaluator']);
  assert.ok(receivedFindings.some(finding => finding.rule === 'STEP_CAPTURE_REQUIRED'));
  assert.ok(receivedFindings.some(finding => finding.rule === 'EVIDENCE_HANDOFF_MISSING'));
  assert.ok(receivedFindings.every(finding => finding.source === 'preflight' && finding.expected));
});

test('malformed, schema-invalid, and unsafe capture manifests stop before the cold evaluator', async t => {
  const source = await readFile(new URL('./fixtures/example-guide.mdx', import.meta.url), 'utf8');
  const cases = [
    ['malformed JSON', '{broken', 'INVALID_MANIFEST_JSON'],
    ['invalid schema', JSON.stringify({ schema_version: 2, viewport: { width: 1600, height: 900 }, captures: [] }), 'INVALID_CAPTURE_MANIFEST'],
    ['unsafe path', JSON.stringify({
      schema_version: 1,
      viewport: { width: 1600, height: 900 },
      captures: [{
        record: '.capture-tmp/records/step.json',
        screenshot: '../outside.png',
        output: 'output/example/images/step.svg',
        annotation: { mode: 'none' },
      }],
    }), 'INVALID_CAPTURE_PATH'],
  ];

  for (const [label, manifest, expectedCode] of cases) {
    const root = await workspace(t);
    await writeFile(path.join(root, 'output/example/guide.mdx'), source);
    await writeFile(path.join(root, '.capture-manifest.json'), manifest);
    let evaluations = 0;

    await assert.rejects(reviewCandidate(root, 'example', {
      preflight: preflightCandidate,
      assessCoverage: () => ({ requiresReview: false, issues: [], counts: { captured: 0 } }),
      buildCaptures: async () => assert.fail(`${label} must stop before capture building.`),
      makeWalkthrough: async () => assert.fail(`${label} must stop before walkthrough building.`),
      evaluate: async () => { evaluations++; },
      inspect: async () => assert.fail(`${label} must stop before final verification.`),
      renderCandidate: async () => assert.fail(`${label} must stop before rendering.`),
    }), error => error.code === expectedCode);

    assert.equal(evaluations, 0, `${label} must stop before evaluator startup`);
  }
});

test('an evaluator pass cannot bypass strict final research-coverage verification', async t => {
  const { root } = await noImageExample(t);
  const stages = [];

  await assert.rejects(reviewCandidate(root, 'example', {
    preflight: preflightCandidate,
    assessCoverage: incompleteCoverage,
    buildCaptures: async () => { stages.push('capture-build'); },
    makeWalkthrough: async () => { stages.push('walkthrough-build'); },
    evaluate: async ({ deferredFindings }) => {
      stages.push('evaluator');
      assert.ok(deferredFindings.some(finding => finding.rule === 'EVIDENCE_HANDOFF_MISSING'));
      return { overall: 'pass' };
    },
    inspect: async () => { stages.push('final-verifier'); return { sha256: 'validated' }; },
    renderCandidate: async () => assert.fail('Incomplete coverage must stop before rendering.'),
  }), error => error.code === 'INCOMPLETE_RESEARCH_COVERAGE' && error.stage === 'research-coverage');

  assert.deepEqual(stages, ['capture-build', 'walkthrough-build', 'evaluator', 'final-verifier']);
});

test('hot preflight still rejects incomplete research coverage before any evaluator', async t => {
  const root = await workspace(t);
  const source = await readFile(new URL('../../packages/guide-contract/v1/example/text-only-layout.mdx', import.meta.url), 'utf8');
  await writeFile(path.join(root, 'output/example/guide.mdx'), source);

  await assert.rejects(preflightCandidate(root, 'example', source, {
    assessCoverage: () => ({
      ...incompleteCoverage(),
      documentedSteps: [{ routeId: 'customer-oauth', stepId: 'create-provider-app' }],
    }),
    onAuthored: async () => {},
    textOnly: true,
  }), { code: 'INCOMPLETE_RESEARCH_COVERAGE' });
});
