import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { readGuideSteps, readSetupPlan } from './guide-layout.js';
import { guideSvgFilenamePattern } from './screenshot-capture.js';

export const researchEvidenceFilename = '.guide-evidence.json';

export async function readResearchEvidence(workspace) {
  const file = path.join(workspace, researchEvidenceFilename);
  const info = await lstat(file).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!info) return { status: 'missing' };
  if (!info.isFile() || info.size > 256 * 1024) return { status: 'invalid' };
  try {
    const evidence = JSON.parse(await readFile(file, 'utf8'));
    if (evidence?.version === 1 && Array.isArray(evidence.routes) && evidence.routes.length <= 20) {
      return { status: 'valid', evidence };
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  return { status: 'invalid' };
}

const stages = ['navigation', 'provider-setup', 'composio-configuration', 'permissions', 'provider-review', 'connection', 'verification'];
const outcomes = ['observed', 'documented', 'blocked', 'out-of-scope'];
const reasons = ['confirmed-access-gate', 'human-verification', 'capture-failed', 'credential-exposure', 'no-ui', 'out-of-scope'];
const externalImageOutcomes = ['accepted', 'no-match', 'search-unavailable'];
const id = value => typeof value === 'string' && value.length <= 120 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
const detail = value => typeof value === 'string' && value.trim().length >= 3 && value.length <= 500 && !/[\r\n]/.test(value);
const credentialQueryKey = /^(?:(?:access|refresh|id)[_-]?token|token|client[_-]?secret|api[_-]?key|password|session[_-]?id|signature|sig|x-(?:amz|goog)-(?:credential|signature))$/i;

function publicSource(value) {
  if (typeof value !== 'string' || value.length > 1000) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password &&
      !Array.from(url.searchParams.keys()).some(key => credentialQueryKey.test(key)) &&
      url.hostname.includes('.') && !url.hostname.endsWith('.local');
  } catch {
    return false;
  }
}

/**
 * Validate relationships and report enumerated outcomes, ordinals, and sourced step IDs.
 * Panel labels, browser observations and source URLs stay in the job workspace.
 */
export async function assessResearchCoverage(workspace, source, { textOnly = false } = {}) {
  const issues = [];
  const noUiSteps = [];
  const documentedSteps = [];
  const imageFallbacks = [];
  const counts = { observed: 0, documented: 0, blocked: 0, outOfScope: 0, captured: 0 };
  const report = () => ({ version: 1, requiresReview: issues.length > 0, counts, issues, noUiSteps, documentedSteps, imageFallbacks });
  const issue = (code, route, state, stage, reason) => issues.push({
    code,
    ...(route !== undefined && { route }),
    ...(state !== undefined && { state }),
    ...(stage && { stage }),
    ...(reason && { reason }),
  });
  const { status, evidence } = await readResearchEvidence(workspace);
  if (status === 'missing') {
    issue('EVIDENCE_HANDOFF_MISSING');
    return report();
  }
  if (status !== 'valid') {
    issue('EVIDENCE_HANDOFF_INVALID');
    return report();
  }

  const setupPlan = readSetupPlan(source);
  const paths = setupPlan?.paths ?? [];
  const comparison = setupPlan?.permissionReview;
  if (!paths.length) {
    issue('EVIDENCE_NO_PRIMARY_ROUTE');
    return report();
  }
  const { steps } = readGuideSteps(source.replace(/^---\s*\r?\n[\s\S]*?\r?\n---\s*\r?\n/, ''));
  if (evidence.routes.some(route => !paths.some(plan => plan.id === route?.id))) issue('EVIDENCE_ROUTE_UNKNOWN');
  for (const [pathIndex, plan] of paths.entries()) {
    const route = pathIndex + 1;
    const matches = evidence.routes.filter(record => record?.id === plan.id);
    const records = matches[0]?.states;
    if (matches.length !== 1 || !Array.isArray(records) || !records.length || records.length > 300) {
      issue('EVIDENCE_ROUTE_STATES_REQUIRED', route);
      continue;
    }

    const written = steps.filter(step => step.sectionId === plan.link.href.slice(1));
    const matchedSteps = new Set(), verifiedStages = new Set(), seenStates = new Set(), seenAssets = new Set();
    const routeNoUiSteps = new Set();
    const routeUiSteps = new Set();
    const routeDocumentedSteps = new Set();
    const documentedStates = new Set();
    const unsourcedStates = [];
    for (const [index, record] of records.entries()) {
      const state = index + 1;
      const stage = stages.includes(record?.stage) ? record.stage : undefined;
      const reason = reasons.includes(record?.reason) ? record.reason : undefined;
      if (!stage || !id(record.id) || seenStates.has(record.id) || !outcomes.includes(record.outcome) ||
          !detail(record.surface) || !detail(record.action) || !detail(record.result) ||
          (record.reason !== undefined && !reason)) {
        issue('EVIDENCE_STATE_INVALID', route, state, stage);
        continue;
      }
      seenStates.add(record.id);
      const { outcome, asset, source, coversPermissions } = record;
      if (textOnly && (['observed','blocked'].includes(outcome) || asset !== undefined ||
          ['capture-failed','credential-exposure'].includes(record.reason) || record.externalImageOutcome !== undefined)) {
        issue('TEXT_LANE_VISUAL_EVIDENCE_INVALID', route, state, stage);
        continue;
      }
      if (coversPermissions !== undefined && (coversPermissions !== true ||
          stage !== 'composio-configuration' || outcome !== 'observed' || asset === undefined || reason)) {
        issue('EVIDENCE_PERMISSION_CAPTURE_REQUIRED', route, state, stage);
        continue;
      }
      if (outcome === 'out-of-scope') {
        counts.outOfScope++;
        if (record.stepId || asset || reason !== 'out-of-scope') issue('EVIDENCE_SCOPE_EXCEPTION_INVALID', route, state, stage);
        continue;
      }
      const step = written.find(step => step.id === record.stepId);
      if (!step) {
        issue('EVIDENCE_STEP_UNKNOWN', route, state, stage);
        continue;
      }
      matchedSteps.add(step.id);
      counts[outcome]++;
      if (asset === undefined && reason !== 'no-ui' && imageFallbacks.length < 100) {
        const external = externalImageOutcomes.includes(record.externalImageOutcome)
          ? record.externalImageOutcome : 'unrecorded';
        imageFallbacks.push({ route, state, stage, live: reason ?? 'unrecorded', external });
      }
      if (reason !== 'no-ui' || asset !== undefined) routeUiSteps.add(step.id);
      if (asset !== undefined) {
        if (typeof asset !== 'string' || !guideSvgFilenamePattern.test(asset)) {
          issue('EVIDENCE_ASSET_FILENAME_INVALID', route, state, stage, 'expected-bare-svg-filename-max-255');
          continue;
        }
        const imageStage = ['permissions', 'provider-review'].includes(stage) ? 'provider-setup' : stage;
        const matchingImage = step.screenshots.some(image =>
          image.sourceKind !== 'external' &&
          path.posix.basename(image.src) === asset &&
          (!image.path || ['shared', plan.id].includes(image.path)) &&
          image.stage === imageStage);
        if (!matchingImage || seenAssets.has(asset) || outcome !== 'observed' || reason) {
          issue('EVIDENCE_CAPTURE_MISMATCH', route, state, stage);
          continue;
        }
        seenAssets.add(asset);
        counts.captured++;
        if (coversPermissions) verifiedStages.add('permissions');
      } else if (reason === 'no-ui' && ['connection', 'verification'].includes(stage) &&
                 ['observed', 'documented'].includes(outcome)) {
        if (!publicSource(source)) {
          issue('EVIDENCE_SOURCE_URL_INVALID', route, state, stage, 'expected-public-https-documentation');
          continue;
        }
        routeNoUiSteps.add(step.id);
      } else if ((outcome === 'documented' && reason !== 'no-ui' && reason !== 'out-of-scope') ||
                 (outcome === 'observed' && source !== undefined && ['credential-exposure', 'capture-failed'].includes(reason))) {
        if (!publicSource(source)) {
          issue('EVIDENCE_SOURCE_URL_INVALID', route, state, stage, 'expected-public-https-documentation');
          continue;
        }
        routeDocumentedSteps.add(step.id);
        documentedStates.add(`${step.id}/${stage}`);
      } else {
        unsourcedStates.push({ stepId: step.id, state, stage, reason });
        continue;
      }
      verifiedStages.add(stage);
    }

    const unsupportedSteps = new Set();
    for (const { stepId, state, stage, reason } of unsourcedStates) {
      if (documentedStates.has(`${stepId}/${stage}`)) continue;
      unsupportedSteps.add(stepId);
      issue('EVIDENCE_STATE_NEEDS_REVIEW', route, state, stage, reason);
    }
    for (const stepId of routeDocumentedSteps) {
      if (!unsupportedSteps.has(stepId)) documentedSteps.push({ routeId: plan.id, stepId });
    }
    for (const stepId of routeNoUiSteps) {
      if (!routeUiSteps.has(stepId)) noUiSteps.push({ routeId: plan.id, stepId });
    }
    for (const [index, step] of written.entries()) {
      if (!matchedSteps.has(step.id)) issue('EVIDENCE_STEP_MISSING', route, index + 1);
      for (const image of step.screenshots) {
        if (image.sourceKind === 'external') continue;
        if (!seenAssets.has(path.posix.basename(image.src))) issue('EVIDENCE_IMAGE_UNMAPPED', route, index + 1);
      }
    }
    const required = ['composio-configuration', 'connection', 'verification'];
    if (plan.requiresProviderSetup !== false) required.push('provider-setup');
    if (plan.steps.some(step => step.kind === 'provider')) required.push('provider-review');
    if (comparison?.permissions?.length &&
        (!comparison.appliesToPathIds?.length || comparison.appliesToPathIds.includes(plan.id))) required.push('permissions');
    for (const stage of required) {
      if (!verifiedStages.has(stage)) issue('EVIDENCE_STAGE_UNVERIFIED', route, undefined, stage);
    }
  }
  return report();
}
