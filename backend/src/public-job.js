function executionValue(value) {
  if (value && typeof value === 'object') return value;
  if (typeof value !== 'string' || !value) return null;
  try { return JSON.parse(value); } catch { return null; }
}

export function publicJob(job) {
  if (!job) return job;
  const execution=executionValue(job.execution);
  // Never let malformed historical diagnostics break a public status response.
  const error=job.error ? (/^Validation failed:/i.test(job.error) ? job.error.slice(0,500) : /^Codex did not produce guide\.mdx; its final message mentions (?:MFA or account verification|sign-in or account access)\. Check the local Codex log for details\.$/i.test(job.error) || job.error==='Codex completed without producing guide.mdx. Check the local Codex log for its final message.' ? job.error : /^Codex browser unavailable:/i.test(job.error) ? 'Playwright could not use the shared browser profile because another session has it open. Close that browser session, then request a retry.' : /Codex exec failed:.*MCP server could not start/i.test(job.error) ? 'Codex could not start one of its configured MCP servers. See the local Codex event log for the server and startup error.' : /^Codex exec failed:/i.test(job.error) ? 'Codex exited unsuccessfully. See the local Codex event log for its final events and stderr.' : 'The worker stopped before completing this step. Check the local job log.') : null;
  return {id:job.id,provider:{id:job.provider_id,slug:job.slug,name:job.name},kind:job.kind,state:job.state,createdAt:job.created_at,updatedAt:job.updated_at,progress:job.progress||null,error,prUrl:job.pr_url,execution};
}
