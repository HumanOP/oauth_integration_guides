import { publicGuide, publicGuideJob } from './provider-guide.js';

function pathStatus(path) {
  if (!path) return null;
  return {
    lane: path.lane || 'cold', state: path.state, attempt: path.attempts,
    lastSuccessfulPhase: path.last_successful_phase ?? path.checkpoint ?? null,
    updatedAt: path.updated_at, phaseUpdatedAt: path.phase_updated_at ?? path.updated_at,
    retryAt: path.retry_at ?? path.next_attempt_at ?? null,
    errorCode: path.error_code ?? null,
    errorStage: path.error_stage ?? null,
  };
}

function publicationStatus(publication) {
  if (!publication) return null;
  return {
    state: publication.state, lane: publication.lane, edition: publication.edition,
    version: publication.version, fingerprint: publication.sha256 ?? null,
    branch: publication.branch, prNumber: publication.pr_number,
    headSha: publication.head_sha, baseSha: publication.base_sha,
    mergeSha: publication.merge_sha ?? publication.merge_commit ?? publication.merged_base_sha ?? null,
    observedVersion: publication.observed_version ?? (publication.state === 'confirmed' ? publication.version : null),
    updatedAt: publication.updated_at, errorCode: publication.error_code ?? null,
  };
}

export function operatorJob(job, live) {
  return {
    job: publicGuideJob(job), live: live ? publicGuide(live) : null,
    paths: { hot: pathStatus(job.paths?.hot), cold: pathStatus(job.paths?.cold ?? (job.paths ? null : job)) },
    candidates: Object.fromEntries(Object.entries(job.candidates || {}).map(([lane, candidate]) => [lane,
      candidate ? { edition: candidate.edition, fingerprint: candidate.sha256, state: candidate.state } : null,
    ])),
    publication: publicationStatus(job.publication ? {
      sha256: job.candidates?.[job.publication.lane]?.sha256,
      ...job.publication,
    } : (job.pr_number ? job : null)),
  };
}
