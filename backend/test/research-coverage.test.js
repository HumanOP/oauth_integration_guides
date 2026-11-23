import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { assessResearchCoverage, researchEvidenceFilename } from '../src/research-coverage.js';
import { GitHub } from '../src/github.js';

const stages = ['provider-setup', 'composio-configuration', 'verification', 'connection', 'permissions', 'provider-review'];
const route = { id: 'oauth', link: { href: '#oauth' }, steps: [{ kind: 'provider' }] };
const plan = { paths: [route], permissionReview: { permissions: [{ id: 'read' }] } };
const source = `export const setupPlan = ${JSON.stringify(plan)};

<section className="guide-content-section" aria-labelledby="oauth">
<div className="guide-step-list">
${stages.map(stage => ['permissions', 'provider-review'].includes(stage)
  ? `<GuideStep id="${stage}"><GuideImage src="/images/article/example/${stage}.svg" walkthroughStage="provider-setup" /></GuideStep>`
  : `<GuideStep id="${stage}">${stage === 'connection' ? 'Connect from the application.' : `<GuideImage src="/images/article/example/${stage}.svg" walkthroughStage="${stage}" />`}</GuideStep>`).join('\n')}
</div>
</section>
`;

function handoff() {
  return {
    version: 1,
    routes: [{ id: 'oauth', states: stages.map(stage => ({
      id: `${stage}-state`, stage, stepId: stage, surface: 'Test control', action: 'Inspect the control',
      result: 'The labelled control is visible and ready.',
      ...(stage === 'connection'
        ? { outcome: 'documented', reason: 'no-ui', source: 'https://docs.example.org/connect' }
        : { outcome: 'observed', asset: `${stage}.svg` }),
    })) }],
  };
}

async function withEvidence(evidence, callback) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'guide-coverage-'));
  try {
    if (evidence) await writeFile(path.join(workspace, researchEvidenceFilename), JSON.stringify(evidence));
    await callback(await assessResearchCoverage(workspace, source));
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

test('coverage accepts route-matched screenshots and sourced application-code actions', async () => {
  await withEvidence(handoff(), report => {
    assert.equal(report.requiresReview, false);
    assert.deepEqual(report.counts, { observed: 5, documented: 1, blocked: 0, outOfScope: 0, captured: 5 });
  });
});

test('missing or mismatched evidence cannot qualify a rendered candidate for auto-merge', async () => {
  await withEvidence(null, report => {
    assert.equal(report.requiresReview, true);
    assert.deepEqual(report.issues, [{ code: 'EVIDENCE_HANDOFF_MISSING' }]);
  });
  const evidence = handoff();
  const [provider, config] = evidence.routes[0].states;
  Object.assign(provider, { outcome: 'blocked', asset: undefined, reason: 'human-verification', result: 'Private browser detail' });
  config.asset = 'provider-setup.svg';
  await withEvidence(evidence, report => {
    assert.equal(report.requiresReview, true);
    assert.ok(report.issues.some(issue => issue.reason === 'human-verification'));
    assert.ok(report.issues.some(issue => issue.code === 'EVIDENCE_CAPTURE_MISMATCH'));
    assert.ok(report.issues.some(issue => issue.code === 'EVIDENCE_STAGE_UNVERIFIED' && issue.stage === 'composio-configuration'));
    assert.doesNotMatch(JSON.stringify(report), /Private browser detail/);
  });
});

test('GitHub poll leaves an evidence-gap PR for human review and tracks its eventual merge', async () => {
  const github = new GitHub({ owner: 'owner', repository: 'repo' });
  const methods = [];
  let merged = false;
  github.request = async method => {
    methods.push(method);
    return { state: 'open', merged, head: { sha: 'validated' } };
  };
  const job = { pr_number: 1, head_sha: 'validated', validation: '{"coverage":{"requiresReview":true}}' };
  assert.equal(await github.review(job), 'waiting');
  assert.deepEqual(methods, ['GET']);
  merged = true;
  assert.equal(await github.review(job), 'merged');
  merged = false;
  assert.equal(await github.review({ ...job, validation: '{"coverage":{"requiresReview":false}}' }), 'merged');
  assert.deepEqual(methods, ['GET', 'GET', 'GET', 'PUT']);
});
