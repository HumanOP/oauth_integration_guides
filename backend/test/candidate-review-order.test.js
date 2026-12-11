import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { reviewCandidate } from '../src/candidate-review.js';

const passingCoverage = { requiresReview: false, issues: [], counts: { captured: 0 } };

async function workspace(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'candidate-review-order-'));
  const output = path.join(root, 'output/example');
  await mkdir(path.join(output, 'images'), { recursive: true });
  await writeFile(path.join(output, 'guide.mdx'), 'Draft guide');
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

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
