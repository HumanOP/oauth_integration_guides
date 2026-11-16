function executionValue(value) {
  if (value && typeof value === 'object') return value;
  if (typeof value !== 'string' || !value) return null;
  try { return JSON.parse(value); } catch { return null; }
}

export function publicProgressMessage(job) {
  const progress=String(job.progress||'').toLowerCase();
  if (job.state==='queued') return 'Your request is in the queue.';
  if (job.state==='researching') return 'We’re researching the provider’s setup process.';
  if (job.state==='generating') return 'We’re researching the provider and creating the guide.';
  if (job.state==='reviewing') {
    if (progress.includes('walkthrough')) return 'We’re building the interactive walkthrough.';
    if (/validat|automated guide checks/.test(progress)) return 'We’re checking the guide content and screenshots.';
    return 'We’re preparing the guide screenshots.';
  }
  if (job.state==='publishing') return 'The guide passed its checks and is being prepared for publication.';
  if (job.state==='awaiting_merge') return 'The guide is waiting for publication.';
  if (job.state==='published') return 'The guide is published.';
  if (job.state==='failed') return 'We couldn’t generate this guide right now. Please try again later.';
  return null;
}

export function publicJob(job) {
  if (!job) return job;
  const execution=executionValue(job.execution);
  // Never let malformed historical diagnostics break a public status response.
  const error=job.error ? (/^Validation failed:/i.test(job.error) ? job.error.slice(0,500) : /^Codex did not produce guide\.mdx; its final message mentions (?:MFA or account verification|sign-in or account access)\. Check the local Codex log for details\.$/i.test(job.error) || job.error==='Codex completed without producing guide.mdx. Check the local Codex log for its final message.' ? job.error : /^Codex browser unavailable:/i.test(job.error) ? 'Playwright could not use the shared browser profile because another session has it open. Close that browser session, then request a retry.' : /Codex exec failed:.*MCP server could not start/i.test(job.error) ? 'Codex could not start one of its configured MCP servers. See the local Codex event log for the server and startup error.' : /^Codex exec failed:/i.test(job.error) ? 'Codex exited unsuccessfully. See the local Codex event log for its final events and stderr.' : 'The worker stopped before completing this step. Check the local job log.') : null;
  return {id:job.id,provider:{id:job.provider_id,slug:job.slug,name:job.name},kind:job.kind,state:job.state,createdAt:job.created_at,updatedAt:job.updated_at,progress:job.progress||null,progressMessage:publicProgressMessage(job),error,prUrl:job.pr_url,execution};
}
