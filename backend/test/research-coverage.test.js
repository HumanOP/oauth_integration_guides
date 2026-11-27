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

async function withEvidence(evidence, callback, guide = source) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'guide-coverage-'));
  try {
    if (evidence) await writeFile(path.join(workspace, researchEvidenceFilename), JSON.stringify(evidence));
    await callback(await assessResearchCoverage(workspace, guide));
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

test('coverage accepts route-matched screenshots and sourced application-code actions', async () => {
  await withEvidence(handoff(), report => {
    assert.equal(report.requiresReview, false);
    assert.deepEqual(report.counts, { observed: 5, documented: 1, blocked: 0, outOfScope: 0, captured: 5 });
    assert.deepEqual(report.noUiSteps, [{ routeId: 'oauth', stepId: 'connection' }]);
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

test('Composio scope selection can verify permissions with one observed capture', async () => {
  const evidence = handoff();
  const states = evidence.routes[0].states;
  states.splice(stages.indexOf('permissions'), 1);
  const guide = source.replace(/^.*<GuideStep id="permissions".*\n/m, '');
  const picker = states.find(state => state.stage === 'composio-configuration');
  await withEvidence(evidence, report => {
    assert.deepEqual(report.issues, [{ code: 'EVIDENCE_STAGE_UNVERIFIED', route: 1, stage: 'permissions' }]);
  }, guide);
  picker.coversPermissions = true;
  await withEvidence(evidence, report => {
    assert.equal(report.requiresReview, false);
    assert.equal(report.counts.captured, 4);
  }, guide);
  Object.assign(picker, { outcome: 'blocked', reason: 'confirmed-access-gate', asset: undefined });
  await withEvidence(evidence, report => {
    assert.ok(report.issues.some(issue => issue.code === 'EVIDENCE_PERMISSION_CAPTURE_REQUIRED'));
    assert.ok(report.issues.some(issue => issue.code === 'EVIDENCE_STAGE_UNVERIFIED' && issue.stage === 'permissions'));
  }, guide);
});

test('no-ui evidence accepts public documentation query parameters and rejects credential parameters', async () => {
  const evidence = handoff();
  const connection = evidence.routes[0].states.find(state => state.stage === 'connection');
  connection.source = 'https://docs.example.org/connect?version=v2';
  await withEvidence(evidence, report => assert.equal(report.requiresReview, false));
  connection.source += '&access_token=private-value';
  await withEvidence(evidence, report => {
    assert.ok(report.issues.some(issue => issue.code === 'EVIDENCE_SOURCE_URL_INVALID'));
    assert.deepEqual(report.noUiSteps, []);
    assert.doesNotMatch(JSON.stringify(report), /private-value/);
  });
});

test('a code action does not waive a screenshot for a UI state in the same step', async () => {
  const evidence = handoff();
  const states = evidence.routes[0].states;
  const connection = states.find(state => state.stage === 'connection');
  states.push({ ...connection, id: 'connection-ui', outcome: 'blocked', reason: 'capture-failed' });
  await withEvidence(evidence, report => {
    assert.deepEqual(report.noUiSteps, []);
    assert.ok(report.issues.some(issue => issue.reason === 'capture-failed'));
  });
});

test('sourced directions cover an untested connection and verification on the same route', async () => {
  const evidence = handoff();
  const states = evidence.routes[0].states;
  const verification = states.find(state => state.stage === 'verification');
  Object.assign(verification, { outcome: 'documented', asset: undefined, source: 'https://docs.example.org/verify' });
  states.push({ ...verification, id: 'verification-blocker', outcome: 'blocked', source: undefined,
    reason: 'confirmed-access-gate', result: 'The assigned test account lacks access.' });
  const guide = source.replace(/<GuideImage [^>]*verification\.svg[^>]*\/>/, 'Check the connection status for the application user.');

  await withEvidence(evidence, report => {
    assert.equal(report.requiresReview, false);
    assert.deepEqual(report.documentedSteps, [{ routeId: 'oauth', stepId: 'verification' }]);
    assert.equal(report.counts.captured, 4);
    assert.equal(report.counts.blocked, 1);
  }, guide);
  delete verification.source;
  await withEvidence(evidence, report => {
    assert.equal(report.requiresReview, true);
    assert.deepEqual(report.documentedSteps, []);
    assert.ok(report.issues.some(issue => issue.code === 'EVIDENCE_STAGE_UNVERIFIED' && issue.stage === 'verification'));
  }, guide);
});

test('a sourced observed action with withheld media can support its step on one row', async () => {
  const evidence = handoff();
  const config = evidence.routes[0].states.find(state => state.stage === 'composio-configuration');
  Object.assign(config,{asset:undefined,reason:'credential-exposure',source:'https://docs.example.org/configure'});
  const guide = source.replace(/<GuideImage [^>]*composio-configuration\.svg[^>]*\/>/, 'Set the credentials from your own app.');
  await withEvidence(evidence, report => {
    assert.equal(report.requiresReview,false);
    assert.deepEqual(report.documentedSteps,[{routeId:'oauth',stepId:config.stepId}]);
    assert.equal(report.counts.captured,4);
  },guide);
  config.source = 'http://docs.example.org/configure';
  await withEvidence(evidence, report => {
    assert.equal(report.requiresReview,true);
    assert.deepEqual(report.documentedSteps,[]);
    assert.ok(report.issues.some(issue=>issue.code==='EVIDENCE_SOURCE_URL_INVALID'));
  },guide);
});

test('evidence accepts matching SVG filenames up to 255 characters and diagnoses invalid asset names', async () => {
  const evidence = handoff();
  const provider = evidence.routes[0].states[0];
  const filename = `${'a'.repeat(251)}.svg`;
  const guide = source.replace('/provider-setup.svg', `/${filename}`);
  provider.asset = filename;
  await withEvidence(evidence, report => assert.equal(report.requiresReview, false), guide);
  for (const asset of [`output/example/images/${filename}`, `a${filename}`]) {
    provider.asset = asset;
    await withEvidence(evidence, report => {
      assert.deepEqual(report.issues[0], {
        code: 'EVIDENCE_ASSET_FILENAME_INVALID', route: 1, state: 1,
        stage: 'provider-setup', reason: 'expected-bare-svg-filename-max-255',
      });
      assert.equal(report.requiresReview, true);
    }, guide);
  }
});

test('a written-only route with unsupported actions fails local coverage checks', async () => {
  const secondary = {
    id: 'managed', link: { href: '#managed' }, steps: [],
    walkthrough: 'written-only', requiresProviderSetup: false,
  };
  const mixedPlan = { ...plan, paths: [route, secondary], permissionReview: { ...plan.permissionReview, appliesToPathIds: ['oauth'] } };
  const guide = source.replace(JSON.stringify(plan), JSON.stringify(mixedPlan)) + `
<section className="guide-content-section" aria-labelledby="managed">
<div className="guide-step-list">
<GuideStep id="managed-config">Open the managed Auth Config form.</GuideStep>
</div>
</section>
`;
  const evidence = handoff();
  evidence.routes.push({
    id: 'managed',
    states: [{
      id: 'managed-form', stepId: 'managed-config', stage: 'composio-configuration',
      outcome: 'blocked', reason: 'confirmed-access-gate', surface: 'Auth Config form',
      action: 'Open settings', result: 'The settings page requires an authorized workspace role.',
    }],
  });
  await withEvidence(evidence, report => {
    assert.equal(report.requiresReview, true);
    assert.equal(report.counts.captured, 5);
    assert.equal(report.counts.blocked, 1);
    assert.ok(report.issues.every(issue => issue.route === 2));
    assert.ok(report.issues.some(issue => issue.reason === 'confirmed-access-gate'));
  }, guide);
});

test('GitHub publishing rejects unchecked or incomplete coverage before contacting GitHub', async () => {
  const github = new GitHub({}, () => assert.fail('GitHub must not be contacted'));
  for (const coverage of [undefined, { requiresReview: true }]) {
    await assert.rejects(github.publish({}, '', { coverage }), /research evidence must pass/);
  }
});

test('GitHub poll does not auto-merge a legacy evidence-gap PR and tracks its external merge', async () => {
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
