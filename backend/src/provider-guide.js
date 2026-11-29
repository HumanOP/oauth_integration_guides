import { publicJob } from './public-job.js';

export async function providerGuideStatus(provider, { store, findGuide }) {
  const managed = store.aggregateGuide?.(provider.id);
  const guide = managed?.live || store.published(provider.id) || await findGuide(provider);
  if (guide) {
    const result = { status: 'available', provider, guide: publicGuide(guide) };
    if (guide.edition === 'screenshots') result.screenshotStatus = 'complete';
    if (guide.edition === 'text') {
      const job = managed?.job;
      const pending = job?.id === guide.job_id && job.state !== 'failed' && job.state !== 'published' &&
        canUpgrade(job, guide.version);
      result.screenshotStatus = pending ? 'pending' : 'unavailable';
    }
    return result;
  }
  const latest = store.providerJob(provider.id);
  const job = managed?.job && (!latest || latest.id === managed.job.id) ? managed.job : latest;
  const progress = publicGuideJob(job);
  if (!progress || progress.state === 'published') return { status: 'not_requested', provider };
  if (progress.state === 'failed') {
    const retryAllowed = !job.pr_number && !/lease expired/i.test(job.error || '') &&
      job.state !== 'blocked' && job.publication?.state !== 'blocked';
    return { status: 'failed', provider, job: progress, retryAllowed };
  }
  return { status: 'in_progress', provider, job: progress };
}

const finishedPaths = new Set(['failed', 'published', 'complete', 'skipped', 'superseded', 'cancelled']);
const publishing = new Set(['preparing', 'publishing', 'awaiting_remote', 'awaiting_merge', 'awaiting_deploy', 'merged']);
const progressOrder = ['queued', 'cleanup_pending', 'researching', 'generating', 'reviewing', 'ready', 'validated', 'candidate_ready', 'approved', 'publishing'];

function canUpgrade(job, liveVersion) {
  const cold = job.paths?.cold;
  const candidate = job.candidates?.cold;
  const publication = job.publication;
  if (publication?.state === 'blocked' || (publication?.state === 'failed' && publication.edition === 'screenshots')) return false;
  if (publication?.edition === 'screenshots' && publication.version !== liveVersion && publishing.has(publication.state)) return true;
  if (candidate) return candidate.edition === 'screenshots' && !finishedPaths.has(cold?.state);
  return !!cold && !finishedPaths.has(cold.state);
}

export function publicGuide(guide) {
  const { provider_id, slug, title, url, edition, version, job_id } = guide;
  return { provider_id, slug, title, url, ...(version && { edition, version, job_id }) };
}

export function publicGuideJob(job) {
  if (!job?.paths) return publicJob(job);
  if (job.state === 'complete' || job.state === 'published') return publicJob({ ...job, state: 'published' });
  if (job.state === 'blocked' || job.state === 'failed') return publicJob({ ...job, state: 'failed' });
  if (publishing.has(job.publication?.state)) return publicJob({ ...job, state: 'publishing', lane: job.publication.lane });
  const path = [job.paths.hot, job.paths.cold]
    .filter(path => path && !finishedPaths.has(path.state))
    .sort((a, b) => progressOrder.indexOf(b.state) - progressOrder.indexOf(a.state))[0];
  if (!path) return publicJob(job);
  const state = ['ready', 'validated', 'candidate_ready', 'approved'].includes(path.state) ? 'publishing' : path.state;
  return publicJob({ ...job, ...path, id: job.id, state });
}
