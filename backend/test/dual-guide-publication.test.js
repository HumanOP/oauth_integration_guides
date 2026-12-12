import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { guideMarkerTags, loadStoredCandidate, pollGuidePublications } from '../src/guide-publisher.js';
import { Store } from '../src/store.js';

const provider = { id: 'test_provider', slug: 'test_provider', name: 'Test Provider' };
const settings = { publicBase: 'https://guides.test', branch: 'main' };

async function harness(t) {
  const work = await mkdtemp(path.join(tmpdir(), 'guide-publication-test-'));
  const store = new Store(':memory:');
  t.after(async () => {
    store.db.close();
    await rm(work, { recursive: true, force: true });
  });
  const prs = [];
  const writes = [];
  let reviewCalls = 0;
  let baseSha = 'initial-base';
  let predecessorSha = null;
  let live = '';
  function merge(pr) {
    baseSha = `merge-${pr.number}`;
    predecessorSha = pr.fileManifest[`frontend/src/content/guides/${pr.job.slug}.mdx`];
    pr.merged = true;
  }
  const github = {
    branchFor: job => `new-guide/${job.slug}-${job.id}`,
    guideBaseState: async () => ({ baseSha, predecessorSha }),
    async publish(job, _workspace, _prepared, options) {
      const { edition, version, branch } = options;
      const number = options.replacePending ? options.previousPrNumber : prs.length + 1;
      assert.equal(options.expectedPredecessorSha, predecessorSha);
      const sequence = writes.length + 1;
      const fileManifest = { [`frontend/src/content/guides/${job.slug}.mdx`]: `guide-blob-${sequence}` };
      const pr = { number, url: `https://github.test/guide/${number}`, sha: `head-${sequence}`, branch, baseSha, predecessorSha, edition, version, fileManifest, job };
      prs[number - 1] = pr;
      writes.push({ pr, options });
      return pr;
    },
    async reconcile(publication) {
      const pr = prs[(publication.pr_number ?? publication.prNumber) - 1];
      assert.ok(pr, 'publisher must reconcile a recorded PR');
      if (!pr.merged && pr.hold) return { state: 'open', headSha: pr.sha, baseSha };
      if (!pr.merged) merge(pr);
      return { state: 'merged', headSha: pr.sha, baseSha, mergeCommitSha: baseSha };
    },
    review: async () => { reviewCalls++; return 'waiting'; },
  };
  const poll = () => pollGuidePublications({ store, github, config: settings, owner: 'test-publisher', fetcher: async () => new Response(live) });
  async function ready(job, lane, edition, existingOwner) {
    const owner = existingOwner ?? `${lane}-${job.id}`;
    const claim = existingOwner ? store.pathJob(job.id, lane) : store.claimPath(owner, 120_000, lane);
    assert.equal(claim?.id, job.id);
    assert.equal(claim.lease_owner, owner);
    const workspace = path.join(work, job.id, lane);
    const sourcePath = path.join('output', job.slug, 'guide.mdx');
    const guideFile = path.join(workspace, sourcePath);
    const source = `---\ndraft: true\n---\n\n${edition} edition for ${job.id}\n`;
    await mkdir(path.dirname(guideFile), { recursive: true });
    await writeFile(guideFile, source);
    const sourceSha256 = createHash('sha256').update(source).digest('hex');
    const images = [];
    if (edition === 'screenshots') {
      const image = Buffer.from('validated screenshot fixture');
      const imageDir = path.join(path.dirname(guideFile), 'images');
      await mkdir(imageDir);
      await writeFile(path.join(imageDir, 'step.svg'), image);
      images.push({ name: 'step.svg', sha256: createHash('sha256').update(image).digest('hex') });
    }
    const validation = {
      ok: true,
      rendered: true,
      coverage: { requiresReview: false },
      ...(lane === 'cold' ? { coldEvaluation: { version: 1, overall: 'pass', guideSha256: sourceSha256, summary: 'Test evaluator passed.', checks: [] } } : {}),
      ...(lane === 'hot' ? { routeCompleteness: {
        overall: 'pass',
        toolkitId: job.provider_id,
        methods: ['your-oauth'],
        schemes: ['oauth2'],
        managedSchemes: [],
        guideSha256: sourceSha256,
        capabilitySource: 'local-catalog',
        capabilityFetchedAt: new Date().toISOString(),
        contentAlignment: {
          verifiedBy: 'authored-layout-validator',
          routes: [{ method: 'your-oauth', pathId: 'customer-oauth', href: '#customer-oauth', stepCount: 1 }],
        },
      } } : {}),
    };
    return store.recordCandidate(job.id, lane, owner, {
      path: workspace, sha256: sourceSha256, edition, version: `${job.id}-${lane}`,
      metadata: { sourcePath, sourceSha256, images, validation },
    });
  }
  function serve(pr) {
    live = guideMarkerTags({ jobId: pr.job.id, providerId: pr.job.provider_id, edition: pr.edition, version: pr.version });
  }
  return { store, prs, writes, poll, ready, serve, merge, get reviewCalls() { return reviewCalls; } };
}

test('text is available only after deployment, then screenshots upgrade the same branch and URL', async t => {
  const { store, prs, poll, ready, serve } = await harness(t);
  const { job } = store.request(provider, { dual: true });
  await ready(job, 'hot', 'text');
  await poll();
  assert.equal(prs.length, 1);
  assert.equal(store.liveGuide(provider.id), undefined);
  await poll();
  assert.equal(store.liveGuide(provider.id), undefined, 'a merge with a stale deployed page cannot open the guide');

  serve(prs[0]);
  await poll();
  const first = store.liveGuide(provider.id);
  assert.equal(first.edition, 'text');
  assert.equal(store.request(provider, { dual: true }).job.id, job.id);

  await ready(job, 'cold', 'screenshots');
  await poll();
  assert.equal(prs.length, 2);
  assert.equal(prs[1].branch, prs[0].branch);
  await poll();
  assert.equal(store.liveGuide(provider.id).version, first.version);
  serve(prs[1]);
  await poll();
  const upgraded = store.liveGuide(provider.id);
  assert.equal(upgraded.edition, 'screenshots');
  assert.equal(upgraded.url, first.url);
});

test('publisher refuses a persisted cold candidate without an evaluator pass', async t => {
  const { store, ready } = await harness(t);
  const { job } = store.request(provider, { dual: true });
  const candidate = await ready(job, 'cold', 'screenshots');
  delete candidate.metadata.validation.coldEvaluation;
  await assert.rejects(loadStoredCandidate(job, candidate), { code: 'COLD_EVALUATION_REQUIRED' });
});

test('publisher refuses a cold pass record tied to a different guide revision', async t => {
  const { store, ready } = await harness(t);
  const { job } = store.request(provider, { dual: true });
  const candidate = await ready(job, 'cold', 'text');
  candidate.metadata.validation.coldEvaluation.guideSha256 = '0'.repeat(64);
  await assert.rejects(loadStoredCandidate(job, candidate, 'cold'), { code: 'COLD_EVALUATION_REQUIRED' });
});

test('publisher rejects vacuous hot route-completeness evidence', async t => {
  const { store, ready } = await harness(t);
  const { job } = store.request(provider, { dual: true });
  const candidate = await ready(job, 'hot', 'text');
  candidate.metadata.validation.routeCompleteness.methods = [];
  candidate.metadata.validation.routeCompleteness.contentAlignment.routes = [];
  await assert.rejects(loadStoredCandidate(job, candidate, 'hot'), { code: 'HOT_AUTH_ROUTE_COMPLETENESS_REQUIRED' });
});

test('already-merged PRs cannot confirm a candidate whose cold evaluation record was lost', async t => {
  const { store, poll, ready } = await harness(t);
  const { job } = store.request(provider, { dual: true });
  await ready(job, 'cold', 'screenshots');
  await poll();
  const row = store.db.prepare("SELECT id, metadata FROM candidates WHERE parent_id=? AND lane='cold'").get(job.id);
  const metadata = JSON.parse(row.metadata);
  delete metadata.validation.coldEvaluation;
  store.db.prepare('UPDATE candidates SET metadata=? WHERE id=?').run(JSON.stringify(metadata), row.id);

  const results = await poll();
  assert.equal(results.at(-1).state, 'blocked');
  assert.equal(results.at(-1).reason, 'COLD_EVALUATION_REQUIRED');
  assert.equal(store.getDualJob(job.id).publication.state, 'blocked');
});

test('invalid lane metadata is explicitly blocked after merge instead of being stranded', async t => {
  for (const state of ['merged', 'awaiting_deploy']) {
    const { store, poll, ready } = await harness(t);
    const { job } = store.request(provider, { dual: true });
    await ready(job, 'hot', 'text');
    await poll();
    store.db.prepare('UPDATE dual_publications SET state=?,lane=NULL WHERE parent_id=?').run(state, job.id);

    const results = await poll();
    assert.equal(results.at(-1).state, 'blocked');
    assert.equal(results.at(-1).reason, 'PUBLICATION_LANE_REQUIRED');
    assert.equal(store.getDualJob(job.id).publication.state, 'blocked');
  }
});

test('open PR is not merged when the stored hot candidate lost its route-completeness record', async t => {
  const harnessResult = await harness(t);
  const { store, prs, poll, ready } = harnessResult;
  const { job } = store.request(provider, { dual: true });
  await ready(job, 'hot', 'text');
  await poll();
  assert.equal(prs.length, 1);
  prs[0].hold = true;

  const row = store.db.prepare("SELECT id, metadata FROM candidates WHERE parent_id=? AND lane='hot'").get(job.id);
  const metadata = JSON.parse(row.metadata);
  delete metadata.validation.routeCompleteness;
  store.db.prepare('UPDATE candidates SET metadata=? WHERE id=?').run(JSON.stringify(metadata), row.id);

  const results = await poll();
  assert.equal(harnessResult.reviewCalls, 0);
  assert.equal(results.at(-1).state, 'blocked');
  assert.equal(results.at(-1).reason, 'HOT_AUTH_ROUTE_COMPLETENESS_REQUIRED');
  assert.equal(store.getDualJob(job.id).publication.state, 'blocked');
});

test('a same-job text result cannot replace screenshots, while a fresh explicit job can publish text', async t => {
  const { store, prs, poll, ready, serve } = await harness(t);
  const { job } = store.request(provider, { dual: true });
  assert.equal(store.claimPath('late-text-worker', 120_000, 'hot').id, job.id);
  await ready(job, 'cold', 'screenshots');
  await poll();
  serve(prs[0]);
  await poll();
  assert.equal(store.liveGuide(provider.id).edition, 'screenshots');
  await ready(job, 'hot', 'text', 'late-text-worker');
  await poll();
  assert.equal(prs.length, 1);
  assert.equal(store.liveGuide(provider.id).edition, 'screenshots');
  assert.equal(store.getDualJob(job.id).candidates.hot.state, 'superseded');

  const { job: revision } = store.request(provider, { dual: true, revision: true });
  assert.notEqual(revision.id, job.id);
  await ready(revision, 'hot', 'text');
  await poll();
  assert.equal(prs.length, 2);
  assert.notEqual(prs[1].branch, prs[0].branch);
  await poll();
  assert.equal(store.liveGuide(provider.id).job_id, job.id);
  serve(prs[1]);
  await poll();
  assert.equal(store.liveGuide(provider.id).job_id, revision.id);
  assert.equal(store.liveGuide(provider.id).edition, 'text');
  serve(prs[0]);
  await poll();
  assert.equal(store.liveGuide(provider.id).job_id, revision.id);
});

test('a valid cold text fallback can publish after hot fails and remains the only active job until live', async t => {
  const { store, prs, poll, ready, serve } = await harness(t);
  const { job } = store.request(provider, { dual: true });
  const hot = store.claimPath('failing-hot-worker', 120_000, 'hot');
  assert.equal(hot.id, job.id);
  store.updatePath(job.id, 'hot', 'failing-hot-worker', { state: 'failed', error: 'No valid text output.' });
  await ready(job, 'cold', 'text');
  await poll();
  assert.equal(prs.length, 1);
  assert.equal(prs[0].edition, 'text');
  await poll();
  assert.equal(store.request(provider, { dual: true, revision: true }).job.id, job.id);
  serve(prs[0]);
  await poll();
  assert.equal(store.liveGuide(provider.id).edition, 'text');
  assert.equal(store.getDualJob(job.id).state, 'published');
});

test('a cold candidate upgrades an open text PR without opening a second PR', async t => {
  const { store, prs, writes, poll, ready } = await harness(t);
  const { job } = store.request(provider, { dual: true });
  await ready(job, 'hot', 'text');
  await poll();
  prs[0].hold = true;
  await ready(job, 'cold', 'screenshots');
  await poll();
  assert.equal(writes.length, 2);
  assert.equal(writes[1].options.replacePending, true);
  assert.equal(prs.length, 1);
  assert.equal(prs[0].edition, 'screenshots');
});

test('a merge that committed before its response was recorded becomes the predecessor of the upgrade', async t => {
  const { store, prs, writes, poll, ready, serve, merge } = await harness(t);
  const { job } = store.request(provider, { dual: true });
  await ready(job, 'hot', 'text');
  await poll();
  merge(prs[0]);
  serve(prs[0]);
  await ready(job, 'cold', 'screenshots');
  await poll();
  assert.equal(store.liveGuide(provider.id).edition, 'text');
  await poll();
  assert.equal(writes.length, 2);
  assert.equal(writes[1].options.replacePending, false);
  assert.equal(prs.length, 2);
});
