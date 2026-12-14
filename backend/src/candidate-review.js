import { appendFile, lstat, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { inspectAuthoredGuideLayout } from './guide-layout.js';
import { renderCandidate as renderPublishedCandidate } from './candidate-render.js';
import { assessResearchCoverage, researchEvidenceFilename } from './research-coverage.js';
import { preflightGuideCaptures } from './screenshot-capture.js';
import { validatePackage } from './validate.js';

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
      expected: code === 'EVIDENCE_STATE_NEEDS_REVIEW'
        ? 'Document the developer action and expected result from an official source, or capture the relevant state.'
        : code === 'EVIDENCE_STAGE_UNVERIFIED'
          ? `Add sourced or captured evidence for ${stage}. Use a separate state row even if this stage shares a written step.`
          : reason ?? 'Resolve the evidence gap using verified research.',
    })),
  });
}

function missingCaptureMessage(message, target) {
  const match = typeof target === 'string' ? target.match(/^(.+)#step-(\d+)$/) : null;
  return match && message.includes(`Setup path ${match[1]} step ${match[2]} needs an illustration or sourced directions for a step without an image`);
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
  if (typeof value === 'string' && value.length <= 160 &&
      /^setupPlan(?:\.[a-zA-Z][a-zA-Z0-9]*|\[\d+\])*$/.test(value)) return value;
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_./#:-]{1,160}$/.test(value)) return undefined;
  if (/https?:|(?:^|[/:])(?:sk[_-]|gh[pousr]_|github_pat_|xox[baprs]-|eyJ)/.test(value)) return undefined;
  return value;
}

export async function preflightCandidate(workspace, slug, authored, { assessCoverage, onAuthored, textOnly = false, deferCoverageToEvaluator = false }) {
  const guide = path.join(workspace, 'output', slug, 'guide.mdx');
  const manifest = path.join(workspace, '.capture-manifest.json');
  const failures = [];
  const deferredFindings = [];
  let coverage;
  let checked;
  let frontmatterError;
  try {
    checked = await validatePackage(path.dirname(guide), slug, {
      authoredOnly: true,
      textOnly,
      resolveEvidence: async () => {
        coverage = await assessCoverage(workspace, authored);
        return coverage;
      },
    });
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    frontmatterError = error;
  }
  const invalidPlan = checked?.issues?.some(({rule}) =>
    ['INVALID_SETUP_PLAN', 'SETUP_PLAN_SCHEMA', 'SETUP_LEGEND_OVERRIDE'].includes(rule));
  try {
    inspectAuthoredGuideLayout(authored, { checkPlanRoutes: !invalidPlan });
  } catch (error) {
    if (!error.correctable) throw error;
    failures.push(Object.assign(error, { stage: 'authored-layout', file: guide }));
  }
  if (frontmatterError && !failures.length) {
    failures.push(candidateError(frontmatterError.message, { code: 'INVALID_GUIDE_FRONTMATTER', stage: 'authored-layout', file: guide }));
  }
  if (!failures.length && !invalidPlan) await onAuthored(authored);
  if (checked && !checked.ok) {
    const deferredCaptureIssues = !deferCoverageToEvaluator || textOnly ? [] : checked.issues.filter(({ rule }) => rule === 'STEP_CAPTURE_REQUIRED');
    const blockingIssues = checked.issues.filter(issue => !deferredCaptureIssues.includes(issue));
    deferredFindings.push(...deferredCaptureIssues.map(({ rule, target, expected }) => ({
      source: 'preflight', stage: 'screenshots', rule, target, expected,
    })));
    const blockingErrors = checked.errors.filter(message =>
      !deferredCaptureIssues.some(issue => missingCaptureMessage(message, issue.target)));
    if (blockingErrors.length || blockingIssues.length) {
      failures.push(candidateError(`Validation failed: ${blockingErrors.join('; ') || 'Resolve the reported structural findings.'}`, {
        code: 'INVALID_CANDIDATE', stage: 'validation', file: guide, issues: blockingIssues,
      }));
    }
  }

  const canMap = checked && !invalidPlan && !checked.issues?.some(({rule}) => rule === 'INVALID_GUIDE_MDX');
  if (!textOnly) {
    try {
      const issues = await preflightGuideCaptures(workspace, slug, authored, { checkMappings: canMap === true });
      if (issues.length) throw candidateError('Fix the missing or invalid capture inputs.', {
        issues, file: manifest, code: 'INVALID_CAPTURE_INPUTS',
      });
    } catch (error) {
      if (!error.correctable) throw error;
      failures.push(Object.assign(error, { stage: 'screenshots', file: error.file || manifest }));
    }
  }
  if (canMap) {
    coverage ??= await assessCoverage(workspace, authored);
    try { requirePublicationCoverage(coverage, workspace); }
    catch (error) {
      if (textOnly || !deferCoverageToEvaluator) failures.push(error);
      else deferredFindings.push(...(error.issues ?? [{ rule: error.code, expected: error.message }]).map(({ rule, target, expected }) => ({
        source: 'preflight', stage: error.stage || 'research-coverage', rule, target, expected,
      })));
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) {
    throw candidateError(failures.map(error => `${error.stage}: ${error.message}`).join('\n'), {
      stage: 'preflight', code: 'CANDIDATE_PREFLIGHT_FAILED',
      issues: failures.flatMap(error => (error.issues?.length ? error.issues : [{ rule: error.code }]).map(issue => ({
        stage: error.stage, file: path.relative(workspace, path.resolve(workspace, error.file)),
        line: error.line, column: error.column, ...issue,
      }))),
    });
  }
  return { coverage, deferredFindings };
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
  const issues = [...new Set((error.issues || []).map(({rule, target, expected, entry: tocEntry, stage, file, line, column}) => JSON.stringify({
    rule, target: safeTarget(target), expected, tocEntry, stage, file: safeTarget(file), line, column,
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
  return { ...entry, issues: issues.slice(0, 20).map(({rule,target,stage})=>({rule,target,stage})) };
}

/** Each attempt starts with authored MDX; generated walkthrough edits are rolled back on error. */
export async function reviewCandidate(workspace, slug, {
  buildCaptures,
  makeWalkthrough,
  inspect,
  renderCandidate = renderPublishedCandidate,
  assessCoverage = assessResearchCoverage,
  preflight,
  textOnly = false,
  evaluate,
  onStage = () => {},
  onAuthored = () => {},
}) {
  const guide = path.join(workspace, 'output', slug, 'guide.mdx');
  let authored, walkthroughStarted = false, stage = 'handoff', coldEvaluation;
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
    let coverage, deferredFindings = [];
    if (preflight) {
      const result = await preflight(workspace, slug, authored, {
        assessCoverage, onAuthored, textOnly,
        deferCoverageToEvaluator: !textOnly && typeof evaluate === 'function',
      });
      // Keep compatibility with injected preflight functions that return coverage directly.
      if (result && typeof result === 'object' && Object.hasOwn(result, 'coverage')) {
        coverage = result.coverage;
        deferredFindings = Array.isArray(result.deferredFindings) ? result.deferredFindings : [];
      } else coverage = result;
    } else {
      inspectAuthoredGuideLayout(authored);
      await onAuthored(authored);
    }
    if (!textOnly) {
      stage = 'screenshots'; onStage(stage);
      await buildCaptures(workspace, slug, { keepIntermediates: true });
      stage = 'walkthrough'; onStage(stage);
      walkthroughStarted = true;
      await makeWalkthrough(path.dirname(guide));
      if (evaluate) {
        stage = 'cold-evaluation'; onStage(stage);
        coldEvaluation = await evaluate({ workspace, slug, guidePath: guide, deferredFindings });
      }
    }
    stage = 'research-coverage';
    coverage ??= await assessCoverage(workspace, authored);
    stage = 'validation'; onStage(stage);
    const checked = await inspect(path.dirname(guide), slug, coverage, { textOnly });
    stage = 'research-coverage'; onStage(stage);
    requirePublicationCoverage(coverage, workspace);
    stage = 'astro-render'; onStage(stage);
    await renderCandidate(workspace, slug, checked);
    return { ...checked, coverage, ...(coldEvaluation ? { coldEvaluation } : {}) };
  } catch (error) {
    // Filesystem/service failures should not consume authoring repair attempts.
    const missingInput = error.code === 'ENOENT' && [guide,path.dirname(guide),path.join(workspace,'output')].includes(error.path);
    if (missingInput) {
      error.code = 'DRAFT_MISSING';
      error.message = 'The expected guide.mdx was missing when authoring ended. Finish the draft from the saved research and captures.';
    }
    error.stage ||= stage;
    error.file ||= guide;
    error.code ||= 'INVALID_CANDIDATE';
    if (error.correctable === undefined) error.correctable = missingInput || error.code === 'INVALID_CANDIDATE' || error instanceof SyntaxError;
    if (walkthroughStarted) await writeFile(guide, authored);
    throw error;
  }
}
