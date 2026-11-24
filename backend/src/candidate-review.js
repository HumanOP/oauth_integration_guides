import { appendFile, lstat, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { inspectAuthoredGuideLayout } from './guide-layout.js';
import { renderCandidate as renderPublishedCandidate } from './candidate-render.js';
import { assessResearchCoverage, researchEvidenceFilename } from './research-coverage.js';

export const blockedHandoffFilename = '.guide-blocked.json';

export function candidateError(message, details = {}) {
  return Object.assign(new Error(message), { correctable: true, ...details });
}

export function requirePublicationCoverage(coverage, workspace) {
  if (coverage?.requiresReview === false) return;
  const findings = coverage?.issues ?? [{ code: 'EVIDENCE_HANDOFF_MISSING' }];
  throw candidateError('Required research evidence is incomplete. Resolve the reported coverage issues before publication.', {
    code: 'INCOMPLETE_RESEARCH_COVERAGE',
    stage: 'research-coverage',
    file: path.join(workspace, researchEvidenceFilename),
    diagnostic: findings,
    issues: findings.map(({ code, route, state, stage, reason }) => ({
      rule: code,
      target: [route && `route-${route}`, state && `entry-${state}`, stage].filter(Boolean).join('/'),
      expected: reason ?? 'Resolve the evidence gap using verified research.',
    })),
  });
}

async function checkBlockedHandoff(workspace) {
  const file = path.join(workspace, blockedHandoffFilename);
  const info = await lstat(file).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!info) return;

  const invalid = () => candidateError(
    'Fix or remove .guide-blocked.json. A terminal handoff must use a documented code and viewport width when required.',
    { file, code: 'INVALID_BLOCKED_HANDOFF' },
  );
  if (!info.isFile() || info.size > 1024) throw invalid();
  let handoff;
  try {
    handoff = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error instanceof SyntaxError) throw invalid();
    throw error;
  }

  const code = handoff?.code;
  const width = handoff?.viewportWidth;
  let message;
  if (code === 'REQUIRED_ACCESS_UNAVAILABLE' && width === undefined) {
    message = 'The guide could not be completed because required access was unavailable.';
  } else if (Number.isInteger(width) && width > 0 && width <= 10000) {
    if (code === 'PAGE_OVERFLOW') message = `The guide still overflows horizontally at ${width}px.`;
    if (code === 'BROKEN_MEDIA_FRAMING') message = `The guide still has broken media framing at ${width}px.`;
  }
  if (!message) throw invalid();
  throw candidateError(message, { file, code, correctable: false });
}

function safeTarget(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_./#:-]{1,160}$/.test(value)) return undefined;
  if (/https?:|(?:^|[/:])(?:sk[_-]|gh[pousr]_|github_pat_|xox[baprs]-|eyJ)/.test(value)) return undefined;
  return value;
}

// Keep diagnostics useful without persisting source snippets or browser contents.
export async function recordReviewFailure(workspace, error, attempt, report) {
  const relative = error.file && path.relative(workspace, path.resolve(workspace, error.file));
  const entry = {
    at: new Date().toISOString(), stage: error.stage || 'validation',
    file: relative && !relative.startsWith('..') && !path.isAbsolute(relative) ? relative : null,
    code: error.code || 'INVALID_CANDIDATE', line: error.line || null,
    column: error.column || null, repairAttempts: attempt,
    correctable: error.correctable === true,
  };
  const issues = [...new Set((error.issues || []).map(({rule, target, expected, entry: tocEntry}) => JSON.stringify({
    rule, target: safeTarget(target), expected, tocEntry,
  })))].map(issue => JSON.parse(issue));
  if (report) {
    const grouped=new Map();
    for (const {rule,target,expected} of issues) {
      const key=JSON.stringify([rule,expected]);
      if (!grouped.has(key)) grouped.set(key, {rule,expected,targets:new Set()});
      if(target) grouped.get(key).targets.add(target);
    }
    const phase=`Review · ${entry.stage}`;
    if (!grouped.size) report('warn',phase,`${entry.code} · attempt ${attempt+1} · ${entry.file ?? 'see job diagnostics'}`);
    for (const {rule,expected,targets} of grouped.values()) {
      const visible=[...targets].slice(0,5).join(', ');
      const extra=targets.size>5?` (+${targets.size-5} more)`:'';
      report('warn',phase,[rule,`attempt ${attempt+1}`,visible && visible+extra,expected].filter(Boolean).join(' · '));
    }
  }
  await appendFile(path.join(workspace, 'validation-events.jsonl'), JSON.stringify(issues.length ? {...entry, issues} : entry) + '\n');
}

/** Each attempt starts with authored MDX; generated walkthrough edits are rolled back on error. */
export async function reviewCandidate(workspace, slug, {
  buildCaptures,
  makeWalkthrough,
  inspect,
  renderCandidate = renderPublishedCandidate,
  assessCoverage = assessResearchCoverage,
  onStage = () => {},
  onAuthored = () => {},
}) {
  const guide = path.join(workspace, 'output', slug, 'guide.mdx');
  let authored, walkthroughStarted = false, stage = 'handoff';
  try {
    await checkBlockedHandoff(workspace);
    stage = 'authored-layout';
    for(const directory of [path.join(workspace,'output'),path.dirname(guide)]){
      const info=await lstat(directory);
      if(info.isSymbolicLink()||!info.isDirectory())throw candidateError('Guide output must use real directories.',{file:directory,code:'INVALID_CANDIDATE_PATH'});
    }
    const info=await lstat(guide);
    if(info.isSymbolicLink()||!info.isFile())throw candidateError('guide.mdx must be a regular file.',{file:guide,code:'INVALID_CANDIDATE_PATH'});
    authored = await readFile(guide, 'utf8');
    onStage(stage);
    inspectAuthoredGuideLayout(authored);
    await onAuthored(authored);
    stage = 'screenshots'; onStage(stage);
    await buildCaptures(workspace, slug, { keepIntermediates: true });
    stage = 'walkthrough'; onStage(stage);
    walkthroughStarted = true;
    await makeWalkthrough(path.dirname(guide));
    stage = 'validation'; onStage(stage);
    const checked = await inspect(path.dirname(guide), slug);
    stage = 'research-coverage'; onStage(stage);
    const coverage = await assessCoverage(workspace, authored);
    requirePublicationCoverage(coverage, workspace);
    stage = 'astro-render'; onStage(stage);
    await renderCandidate(workspace, slug, checked);
    return { ...checked, coverage };
  } catch (error) {
    // Filesystem/service failures should not consume authoring repair attempts.
    const missingInput = error.code === 'ENOENT' && [guide,path.dirname(guide),path.join(workspace,'output')].includes(error.path);
    error.stage ||= stage;
    error.file ||= guide;
    error.code ||= 'INVALID_CANDIDATE';
    if (error.correctable === undefined) error.correctable = missingInput || error.code === 'INVALID_CANDIDATE' || error instanceof SyntaxError;
    if (walkthroughStarted) await writeFile(guide, authored);
    throw error;
  }
}
