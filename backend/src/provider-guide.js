import { publicJob } from './public-job.js';

export async function providerGuideStatus(provider, { store, findGuide }) {
  const guide = await findGuide(provider) || store.published(provider.id);
  if (guide) return { status: 'available', provider, guide };
  const job = store.providerJob(provider.id);
  if (!job || job.state === 'published') return { status: 'not_requested', provider };
  if (job.state === 'failed') {
    const retryAllowed = !job.pr_number && !/lease expired/i.test(job.error || '');
    return { status: 'failed', provider, job: publicJob(job), retryAllowed };
  }
  return { status: 'in_progress', provider, job: publicJob(job) };
}
