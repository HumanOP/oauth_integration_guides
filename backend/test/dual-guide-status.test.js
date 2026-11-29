import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { providerGuideStatus } from '../src/provider-guide.js';
import { operatorJob } from '../src/operator-job.js';
import { findPublishedGuide } from '../src/local-guides.js';

const provider = { id: 'discord', slug: 'discord', name: 'Discord' };
const job = { id: 'one', provider_id: provider.id, slug: provider.slug, name: provider.name, kind: 'new', state: 'queued' };
const liveText = { provider_id: provider.id, slug: provider.slug, title: 'Discord', url: 'https://guides.test/auth/discord', job_id: job.id, edition: 'text', version: 'text-1' };

function status({ current = job, live = null, checkout = null } = {}) {
  return providerGuideStatus(provider, {
    store: {
      aggregateGuide: () => ({ live, job: current }),
      providerJob: () => current,
      published: () => null,
    },
    findGuide: async () => checkout,
  });
}

test('the waiting page follows whichever active path is closer to publication', async () => {
  const paths = { hot: { lane: 'hot', state: 'failed' }, cold: { lane: 'cold', state: 'reviewing' } };
  const fallback = await status({ current: { ...job, paths } });
  assert.equal(fallback.status, 'in_progress');
  assert.equal(fallback.job.id, job.id);
  assert.equal(fallback.job.lane, 'cold');
  assert.equal(fallback.job.state, 'reviewing');
  const publishing = await status({ current: { ...job, paths, publication: { state: 'awaiting_deploy', lane: 'hot' } } });
  assert.equal(publishing.job.state, 'publishing');
  assert.equal(publishing.job.lane, 'hot');
});

test('the nudge follows the cold path for the displayed job and the deployed version wins over the checkout', async () => {
  for (const [current, screenshotStatus] of [
    [{ ...job, paths: { cold: { state: 'cleanup_pending' } } }, 'pending'],
    [{ ...job, paths: { cold: { state: 'failed' } } }, 'unavailable'],
    [{ ...job, paths: { cold: { state: 'ready' } }, candidates: { cold: { edition: 'text' } } }, 'unavailable'],
    [{ ...job, id: 'two', paths: { cold: { state: 'queued' } } }, 'unavailable'],
  ]) {
    const response = await status({ current, live: liveText, checkout: { ...liveText, edition: 'screenshots', version: 'stale' } });
    assert.equal(response.status, 'available');
    assert.deepEqual(response.guide, liveText);
    assert.equal(response.screenshotStatus, screenshotStatus);
  }
  const liveScreenshots = { ...liveText, edition: 'screenshots', version: 'screenshots-1' };
  const response = await status({ current: { ...job, id: 'two' }, live: liveScreenshots });
  assert.equal(response.screenshotStatus, 'complete');
});

test('operator status shows both paths and publication details without raw tool errors', () => {
  const detail = operatorJob({
    ...job,
    paths: { hot: { lane: 'hot', state: 'generating', attempts: 2 }, cold: { lane: 'cold', state: 'failed', error: 'private input', error_code: 'VALIDATION_FAILED' } },
    publication: { state: 'awaiting_deploy', lane: 'hot', pr_number: 41, head_sha: 'abc', error: 'private response' },
  }, liveText);
  assert.equal(detail.paths.hot.attempt, 2);
  assert.equal(detail.paths.cold.errorCode, 'VALIDATION_FAILED');
  assert.equal(detail.publication.prNumber, 41);
  assert.equal(detail.live.version, liveText.version);
  assert.doesNotMatch(JSON.stringify(detail), /private/);
});

test('a managed guide in the checkout does not count as deployed', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'guide-edition-lookup-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'discord.mdx');
  const header = '---\ntitle: How to connect Discord to Composio\ndraft: false\ndestination: internal\n';
  const settings = { publicBase: 'https://guides.test' };
  await writeFile(file, `${header}guideVersion: candidate-only\n---\n`);
  assert.equal(await findPublishedGuide(provider, settings, directory), null);
  await writeFile(file, `${header}---\n`);
  assert.equal((await findPublishedGuide(provider, settings, directory)).url, liveText.url);
});
