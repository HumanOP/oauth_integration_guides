export function publicProgressMessage(job) {
  const progress = String(job.progress || '').toLowerCase();
  if (job.state === 'queued') return 'Your request is in the queue.';
  if (job.state === 'cleanup_pending') return 'Your guide request is in progress. This page will update automatically.';
  if (job.state === 'researching') return 'We’re checking the provider’s requirements and setup options.';
  if (job.state === 'generating') {
    if (job.lane === 'hot') return 'We’re researching the setup and writing the guide.';
    if (progress.includes('completed generation')) return 'The guide draft is ready. We’re preparing its screenshots and walkthrough.';
    if (progress.includes('started mcp_tool_call')) return 'We’re inspecting the provider and Composio setup steps.';
    if (progress.includes('completed mcp_tool_call')) return 'We’re gathering the steps and drafting the guide.';
    return 'We’re researching the setup and writing the guide.';
  }
  if (job.state === 'reviewing') {
    if (job.lane === 'hot') return 'We’re checking the guide steps and links.';
    if (progress.includes('walkthrough')) return 'We’re assembling the interactive walkthrough from the guide screenshots.';
    if (/validat|automated guide checks/.test(progress)) return 'We’re checking the guide steps, screenshots, and links.';
    if (/annotat|screenshot/.test(progress)) return 'We’re preparing and annotating the guide screenshots.';
    return 'We’re preparing the guide for its final checks.';
  }
  if (job.state === 'awaiting_merge' && progress.includes('human review')) return 'The guide needs a review of its setup evidence before publication.';
  if (job.state === 'publishing' || job.state === 'awaiting_merge') return 'The guide passed its checks. We’re finishing publication.';
  if (job.state === 'published') return 'The guide is published.';
  if (job.state === 'failed') return 'We couldn’t finish this guide right now. You can submit another request later.';
  return 'We’re checking your guide request.';
}

export function publicJob(job) {
  if (!job) return job;
  const failed = job.state === 'failed';
  return {
    id: job.id,
    provider: { id: job.provider_id, slug: job.slug, name: job.name },
    kind: job.kind,
    ...(job.lane && { lane: job.lane }),
    state: job.state,
    createdAt: job.created_at,
    updatedAt: job.updated_at,
    phaseUpdatedAt: job.phase_updated_at ?? job.updated_at,
    activityAt: job.activity_at ?? job.updated_at,
    progressMessage: publicProgressMessage(job),
    error: failed ? 'We couldn’t finish this guide right now. Please try again later.' : null,
  };
}
