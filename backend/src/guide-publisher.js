import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';
import { guideEvent } from './logger.js';

export const publicationLanes = Object.freeze({ hot: 'text', cold: 'screenshots' });
const editions = new Set(['text', 'screenshots']);
const publicationWorkerOwner = `guide-publisher-${randomUUID()}`;

export function normalizeEdition(value) {
  if (!editions.has(value)) throw Error('Guide edition must be text or screenshots');
  return value;
}

function escapeHtml(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/** Add durable publication identity to the guide frontmatter. */
export function guidePublicationSource(source, { jobId, providerId, edition, version }) {
  normalizeEdition(edition);
  if (typeof source !== 'string') throw Error('Guide source must be text');
  const header = source.match(/^(---\s*\r?\n)([\s\S]*?)(\r?\n---(?:\s*\r?\n|$))/);
  if (!header) throw Error('Guide source has no YAML frontmatter');
  const document = YAML.parseDocument(header[2]);
  if (document.errors.length || !YAML.isMap(document.contents)) throw Error('Guide frontmatter is invalid YAML');
  document.set('draft', false);
  document.set('guideJobId', jobId);
  document.set('guideEdition', edition);
  document.set('guideVersion', version);
  document.set('guideProviderId', providerId);
  return `${header[1]}${document.toString({ lineWidth: 0 }).trimEnd()}${header[3]}${source.slice(header[0].length)}`;
}

export function guideFileManifest(files) {
  return Object.fromEntries(files.map(file => [file.path,
    createHash('sha1').update(`blob ${file.content.length}\0`).update(file.content).digest('hex')
  ]).sort(([left], [right]) => left.localeCompare(right)));
}

export function sameFileManifest(left, right) {
  const a = typeof left === 'string' ? JSON.parse(left) : left;
  const b = typeof right === 'string' ? JSON.parse(right) : right;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const ak = Object.keys(a).sort(), bk = Object.keys(b).sort();
  return ak.length === bk.length && ak.every((key, index) => key === bk[index] && a[key] === b[key]);
}

export function extractGuideMarkers(html) {
  const markers = {};
  for (const tag of String(html).match(/<meta\b[^>]*>/gi) || []) {
    const attributes = {};
    for (const match of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
      attributes[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? '';
    }
    const name = attributes.name?.toLowerCase();
    const key = ({ 'guide-version': 'version', 'guide-job-id': 'jobId', 'guide-edition': 'edition', 'guide-provider-id': 'providerId' })[name];
    if (key && typeof attributes.content === 'string') markers[key] = attributes.content;
  }
  return markers;
}

export function liveGuideMatches(html, expected) {
  const markers = extractGuideMarkers(html);
  return Boolean(expected?.version && expected?.jobId && expected?.edition && expected?.providerId &&
    markers.version === expected.version && markers.jobId === expected.jobId &&
    markers.edition === expected.edition && markers.providerId === expected.providerId);
}

export function guideMarkerTags({ jobId, providerId, edition, version }) {
  normalizeEdition(edition);
  return [
    ['guide-version', version], ['guide-job-id', jobId],
    ['guide-edition', edition], ['guide-provider-id', providerId],
  ].map(([name, content]) => `<meta name="${name}" content="${escapeHtml(content)}">`).join('\n');
}

export async function loadStoredCandidate(job, candidate, expectedLane) {
  if (!candidate) throw Object.assign(new Error('Stored guide candidate is missing.'), { code: 'CANDIDATE_VALIDATION_REQUIRED' });
  if (expectedLane && candidate.lane !== expectedLane) throw Object.assign(new Error(`Stored guide candidate lane does not match the intended ${expectedLane} publication.`), { code: 'CANDIDATE_LANE_MISMATCH' });
  const lane = expectedLane || candidate.lane;
  if (lane === 'hot' && candidate.edition !== 'text') throw Object.assign(new Error('Hot candidates must publish as text editions.'), { code: 'CANDIDATE_LANE_EDITION_MISMATCH' });
  if (lane === 'cold' && !['text', 'screenshots'].includes(candidate.edition)) throw Object.assign(new Error('Cold candidates must publish as text or screenshots editions.'), { code: 'CANDIDATE_LANE_EDITION_MISMATCH' });
  const metadata = typeof candidate.metadata === 'string' ? JSON.parse(candidate.metadata || '{}') : (candidate.metadata || {});
  const workspace = candidate.workspace || metadata.workspace || candidate.path;
  if (typeof workspace !== 'string' || !path.isAbsolute(workspace)) throw Error('Candidate workspace path is missing');
  const sourcePath = candidate.sourcePath || metadata.sourcePath || path.join('output', job.slug, 'guide.mdx');
  if (path.isAbsolute(sourcePath) || sourcePath.split(/[\\/]/).includes('..')) throw Error('Candidate guide path is invalid');
  const source = await readFile(path.join(workspace, sourcePath), 'utf8');
  const sourceSha256 = createHash('sha256').update(source).digest('hex');
  const expectedSourceHash = candidate.sourceSha256 || metadata.sourceSha256 || candidate.sha256;
  if (expectedSourceHash && sourceSha256 !== expectedSourceHash) throw Error('Stored guide candidate changed after validation');
  const imageEntries = Array.isArray(candidate.images) ? candidate.images : (Array.isArray(metadata.images) ? metadata.images : []);
  const images = [];
  for (const entry of imageEntries) {
    const name = typeof entry === 'string' ? entry : entry?.name;
    if (typeof name !== 'string' || path.basename(name) !== name || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name)) throw Error('Candidate image name is invalid');
    const content = await readFile(path.join(workspace, 'output', job.slug, 'images', name));
    if (entry && typeof entry === 'object' && entry.sha256 && createHash('sha256').update(content).digest('hex') !== entry.sha256) throw Error(`Stored candidate image changed after validation: ${name}`);
    images.push({ name, content });
  }
  const rawValidation = candidate.validation || metadata.validation || {};
  const validation = typeof rawValidation === 'string' ? JSON.parse(rawValidation || '{}') : rawValidation;
  const coverage = validation.coverage || candidate.coverage || metadata.coverage;
  if (validation.ok !== true || validation.rendered !== true || !coverage) throw Error('Candidate has no successful rendered validation record');
  if (coverage.requiresReview !== false) throw Error('Guide research evidence must pass before publishing.');
  if ((lane === 'cold' || (!expectedLane && candidate.edition === 'screenshots')) &&
      (validation.coldEvaluation?.overall !== 'pass' || validation.coldEvaluation?.guideSha256 !== sourceSha256)) {
    throw Object.assign(new Error('Cold candidate has no passing cold-lane evaluation record.'), { code: 'COLD_EVALUATION_REQUIRED' });
  }
  const routeCompleteness = validation.routeCompleteness;
  const capabilitySourceValid = ['local-catalog', 'composio-api'].includes(routeCompleteness?.capabilitySource);
  const routeMethods = routeCompleteness?.methods;
  const alignedRoutes = routeCompleteness?.contentAlignment?.routes;
  const alignedMethods = Array.isArray(alignedRoutes) ? alignedRoutes.map(route => route?.method) : [];
  const routeMethodSet = new Set(alignedMethods);
  const routePathIds = Array.isArray(alignedRoutes) ? alignedRoutes.map(route => route?.pathId) : [];
  const routeHrefs = Array.isArray(alignedRoutes) ? alignedRoutes.map(route => route?.href) : [];
  const contentAlignmentValid = routeCompleteness?.contentAlignment?.verifiedBy === 'authored-layout-validator' &&
    Array.isArray(routeMethods) && routeMethods.length > 0 && routeMethods.every(method => typeof method === 'string' && method.length > 0) &&
    new Set(routeMethods).size === routeMethods.length && Array.isArray(alignedRoutes) &&
    alignedRoutes.length === routeMethods.length && routeMethods.every(method => routeMethodSet.has(method)) &&
    routeMethodSet.size === routeMethods.length && new Set(routePathIds).size === routePathIds.length &&
    new Set(routeHrefs).size === routeHrefs.length &&
    alignedRoutes.every(route => typeof route?.method === 'string' && typeof route?.pathId === 'string' && route.pathId.length > 0 &&
      typeof route?.href === 'string' && route.href.length > 1 && route.href.startsWith('#') && Number.isInteger(route?.stepCount) && route.stepCount > 0);
  if (lane === 'hot' &&
      (routeCompleteness?.overall !== 'pass' || routeCompleteness.guideSha256 !== sourceSha256 ||
        routeCompleteness.toolkitId !== job.provider_id || !capabilitySourceValid || !Number.isFinite(Date.parse(routeCompleteness.capabilityFetchedAt || '')) || !contentAlignmentValid)) {
    throw Object.assign(new Error('Hot candidate has no passing authentication-route completeness record for this guide.'), {
      code: 'HOT_AUTH_ROUTE_COMPLETENESS_REQUIRED',
    });
  }
  return { source, images, coverage, sha256: sourceSha256, edition: candidate.edition };
}

export function choosePublicationCandidate(parent) {
  const candidates = parent?.candidates || {};
  const screenshots = candidates.cold || candidates.screenshots;
  const text = candidates.hot || candidates.text;
  const ready = candidate => candidate && ['candidate_ready', 'ready', 'validated'].includes(candidate.state);
  if (parent?.publication?.state === 'confirmed') {
    if (parent.publication.edition !== 'text') return null;
    if (ready(screenshots) && screenshots.edition === 'screenshots') return { lane: 'cold', candidate: screenshots, edition: 'screenshots' };
    if (ready(text) && text.edition === 'screenshots') return { lane: 'hot', candidate: text, edition: 'screenshots' };
    return null;
  }
  if (ready(screenshots) && screenshots.edition === 'screenshots') return { lane: 'cold', candidate: screenshots, edition: 'screenshots' };
  if (ready(text) && text.edition === 'screenshots') return { lane: 'hot', candidate: text, edition: 'screenshots' };
  if (ready(text) && text.edition === 'text') return { lane: 'hot', candidate: text, edition: 'text' };
  if (ready(screenshots) && screenshots.edition === 'text') return { lane: 'cold', candidate: screenshots, edition: 'text' };
  return null;
}

function retryablePublicationError(error) {
  return error?.retryable === true || error instanceof TypeError ||
    /fetch failed|timed? ?out|network|ECONN|EAI_AGAIN|socket hang up|could not resolve|failed to connect|connection timed out|rpc failed|remote end hung up|unexpected disconnect|unable to access|GitHub .*: (429|5\d\d)\b/i.test(String(error?.message || error));
}

function publicationFields(parent, publication = {}) {
  return {
    jobId: parent.id, providerId: parent.provider_id,
    lane: publication.lane ?? null, edition: publication.edition ?? null, version: publication.version ?? null,
    prNumber: publication.prNumber ?? publication.pr_number ?? null,
    headSha: publication.headSha ?? publication.head_sha ?? null,
    baseSha: publication.baseSha ?? publication.base_sha ?? null,
    predecessorSha: publication.predecessorSha ?? publication.predecessor_sha ?? null,
    mergedBaseSha: publication.mergedBaseSha ?? publication.merged_base_sha ?? null,
  };
}

/**
 * Open the next lane PR only after recording a durable publication intent.
 * The caller owns scheduling; this helper is safe to retry after a process restart.
 */
export async function startGuidePublication({ store, github, config, parent, lane, candidate, owner, leaseMs = 120_000, claimed = false }) {
  if (!['hot', 'cold'].includes(lane)) throw Object.assign(new Error('Cannot start guide publication without a valid hot or cold lane.'), { code: 'PUBLICATION_LANE_REQUIRED' });
  const edition = candidate?.edition || publicationLanes[lane];
  normalizeEdition(edition);
  if (!candidate) throw Error('Guide candidate is missing');
  const claimOwner = owner || `publisher-${randomUUID()}`;
  if (!claimed && store.claimPublication && !store.claimPublication(parent.id, claimOwner, leaseMs, lane)) return null;
  let leaseLost=false;
  const assertLease=()=>{
    if(leaseLost) throw Object.assign(new Error('Publication lease lost before remote write.'),{publicationLeaseLost:true});
    if(store.heartbeatPublication&&!store.heartbeatPublication(parent.id,claimOwner,leaseMs)) {
      leaseLost=true;
      throw Object.assign(new Error('Publication lease lost before remote write.'),{publicationLeaseLost:true});
    }
  };
  const leaseTimer=setInterval(()=>{
    try { if(store.heartbeatPublication&&!store.heartbeatPublication(parent.id,claimOwner,leaseMs)) leaseLost=true; }
    catch { leaseLost=true; }
  },Math.max(1000,Math.floor(leaseMs/3)));
  leaseTimer.unref?.();
  try {
  const version = candidate.version || candidate.metadata?.version || randomUUID();
  const branch = github.branchFor(parent);
  const expectedPrevious = parent.publication || {};
  const persistedIntent=typeof expectedPrevious.result==='string'?JSON.parse(expectedPrevious.result||'{}'):(expectedPrevious.result||{});
  const replaceAfterMerge = expectedPrevious.state === 'merged' || expectedPrevious.state === 'awaiting_deploy' || expectedPrevious.state === 'confirmed' || (persistedIntent.replacing===true&&!persistedIntent.replacePending);
  const replacePending = edition === 'screenshots' && (
    (expectedPrevious.state === 'awaiting_merge' && expectedPrevious.edition === 'text') ||
    ((expectedPrevious.state === 'publishing' || expectedPrevious.state === 'awaiting_remote') && persistedIntent.replacePending === true)
  );
  const replaceExisting=replaceAfterMerge||replacePending;
  const previousPrNumber = expectedPrevious.prNumber ?? expectedPrevious.pr_number;
  const previousHeadSha = expectedPrevious.headSha ?? expectedPrevious.head_sha;
  const previousBranchSha = persistedIntent.branchHeadSha || previousHeadSha;
  let prepared;
  try { prepared = await loadStoredCandidate(parent, candidate, lane); }
  catch (error) {
    store.setPublication?.(parent.id, claimOwner, { state: 'blocked', lane, edition, version, error: String(error?.message || error).slice(0, 4000) });
    throw error;
  }
  const guidePath = `frontend/src/content/guides/${parent.slug}.mdx`;
  const previousManifest = typeof (expectedPrevious.file_manifest || expectedPrevious.fileManifest) === 'string'
    ? JSON.parse(expectedPrevious.file_manifest || expectedPrevious.fileManifest)
    : (expectedPrevious.file_manifest || expectedPrevious.fileManifest || {});
  const knownPredecessor = replaceAfterMerge ? previousManifest[guidePath]
    : replacePending ? (expectedPrevious.predecessorSha ?? expectedPrevious.predecessor_sha)
      : (candidate.predecessorSha ?? candidate.predecessor_sha ?? candidate.baseGuideSha ?? candidate.base_guide_sha);
  const baseState = await github.guideBaseState(parent.slug);
  assertLease();
  if (parent.kind === 'new' && !replaceExisting && knownPredecessor === undefined && baseState.predecessorSha !== null) {
    store.setPublication?.(parent.id, claimOwner, { state: 'blocked', lane, edition, version, error: 'A guide with this slug already exists on the base branch.' });
    throw Error('A guide with this slug already exists on the base branch.');
  }
  const predecessorSha = knownPredecessor === undefined ? baseState.predecessorSha : knownPredecessor;
  if (replaceExisting && predecessorSha !== baseState.predecessorSha) {
    store.setPublication?.(parent.id, claimOwner, { state: 'blocked', lane, edition, version, error: 'The guide on the base branch no longer matches the previously confirmed edition.' });
    throw Error('The guide on the base branch no longer matches the previously confirmed edition.');
  }
  const intent = {
    state: 'publishing', lane, edition, version, branch,
    base_sha: baseState.baseSha, predecessorSha,
    result: { replacing: replaceExisting, replacePending, branchHeadSha:previousBranchSha },
    ...(replaceExisting && { pr_number: previousPrNumber, head_sha: previousHeadSha, pr_url: expectedPrevious.prUrl ?? expectedPrevious.pr_url, file_manifest: expectedPrevious.file_manifest || expectedPrevious.fileManifest }),
  };
  assertLease();
  store.setPublication?.(parent.id, claimOwner, intent);
  guideEvent('info','publication_intent_recorded',publicationFields(parent,intent));
  try {
    const pr = await github.publish(parent, candidate.workspace || candidate.path, prepared, {
      edition, version, branch, replaceExisting, replacePending,
      previousPrNumber, previousHeadSha,
      expectedBranchSha: previousBranchSha,
      previousFileManifest: expectedPrevious.file_manifest || expectedPrevious.fileManifest,
      expectedPredecessorSha: predecessorSha,
      beforePush:assertLease,beforePullRequest:assertLease,
    });
    const fields = {
      state: 'awaiting_merge', lane, edition, version, branch: pr.branch,
      pr_number: pr.number, pr_url: pr.url, head_sha: pr.sha, base_sha: pr.baseSha,
      predecessorSha: pr.predecessorSha, file_manifest: pr.fileManifest, result: null, error: null,
    };
    assertLease();
    store.setPublication?.(parent.id, claimOwner, fields);
    guideEvent('info','publication_pr_persisted',publicationFields(parent,fields));
    return fields;
  } catch (error) {
    if (replacePending && !error?.publicationLeaseLost) {
      let priorState=null;
      try {
        priorState=error?.publicationState==='awaiting_deploy'
          ? {state:'merged',baseSha:error.mergedBaseSha,branchHeadSha:error.branchHeadSha}
          : await github.reconcile({pr_number:previousPrNumber,head_sha:previousHeadSha,branch,slug:parent.slug,
            file_manifest:expectedPrevious.file_manifest||expectedPrevious.fileManifest,
            predecessorSha:expectedPrevious.predecessorSha??expectedPrevious.predecessor_sha});
      } catch { /* A retry will reconcile the recorded guarded replacement intent. */ }
      if(priorState?.state==='merged') {
        const restored={
          state:'awaiting_deploy',lane:expectedPrevious.lane||'hot',edition:expectedPrevious.edition||'text',version:expectedPrevious.version,
          pr_number:previousPrNumber,pr_url:expectedPrevious.prUrl??expectedPrevious.pr_url,
          head_sha:previousHeadSha,base_sha:expectedPrevious.baseSha??expectedPrevious.base_sha,
          predecessorSha:expectedPrevious.predecessorSha??expectedPrevious.predecessor_sha,
          mergedBaseSha:priorState.baseSha||null,branch,
          file_manifest:expectedPrevious.file_manifest||expectedPrevious.fileManifest,
          result:{replacing:false,branchHeadSha:priorState.branchHeadSha||previousBranchSha},error:null,
        };
        store.setPublication?.(parent.id,claimOwner,restored);
        guideEvent('info','publication_merge_reconciled_before_upgrade',{
          ...publicationFields(parent,restored),mergeSha:priorState.baseSha||null,branchHeadSha:priorState.branchHeadSha||previousBranchSha,
        });
        return restored;
      }
    }
    const retryable=retryablePublicationError(error);
    const failureState=error?.publicationState || (retryable ? 'awaiting_remote' : 'blocked');
    if(!error?.publicationLeaseLost) store.setPublication?.(parent.id, claimOwner, {
      state: failureState,
      lane, edition, version, branch, error: String(error?.message || error).slice(0, 4000),
    });
    guideEvent(retryable?'warn':'error',retryable?'publication_remote_pending':'publication_blocked',{
      ...publicationFields(parent,{lane,edition,version,branch}),errorClass:error?.name||'Error',errorCode:error?.code||null,
    });
    throw error;
  }
  } finally { clearInterval(leaseTimer); }
}

/** Poll outstanding PRs and promote only editions proven live by their HTML markers. */
export async function pollGuidePublications({ store, github, config, fetcher = fetch, owner = publicationWorkerOwner, leaseMs = 120_000 }) {
  const jobs = store.publicationJobs?.() || [];
  const results = [];
  const activeLeases=new Set();
  const leaseTimer=setInterval(()=>{
    for(const parentId of activeLeases) {
      try { if(store.heartbeatPublication&&!store.heartbeatPublication(parentId,owner,leaseMs)) activeLeases.delete(parentId); }
      catch { activeLeases.delete(parentId); }
    }
  },Math.max(1000,Math.floor(leaseMs/3)));
  leaseTimer.unref?.();
  try {
  for (const listed of jobs) {
    const parent = store.getDualJob?.(listed.id) || listed;
    const publication = parent.publication || {};
    const lane = publication.lane;
    if (['publishing','awaiting_remote','awaiting_merge','merged','awaiting_deploy'].includes(publication.state) && !['hot','cold'].includes(lane)) {
      const error='Active publication has no valid hot or cold lane; refusing replay and merge until its lane is repaired.';
      guideEvent('error','publication_lane_invalid',{jobId:parent.id,publicationState:publication.state,lane:lane??null,edition:publication.edition??null,code:'PUBLICATION_LANE_REQUIRED'});
      if (store.claimInvalidPublication?.(parent.id,owner,leaseMs)) {
        activeLeases.add(parent.id);
        store.setPublication?.(parent.id,owner,{state:'blocked',error:`PUBLICATION_LANE_REQUIRED: ${error}`});
        results.push({id:parent.id,state:'blocked',lane:lane??null,reason:'PUBLICATION_LANE_REQUIRED',error});
      } else results.push({id:parent.id,state:publication.state,lane:lane??null,reason:'PUBLICATION_LANE_REQUIRED',error});
      continue;
    }
    const publicationIntent=typeof publication.result==='string'?JSON.parse(publication.result||'{}'):(publication.result||{});
    const replaying=publication.state==='publishing'||(publication.state==='awaiting_remote'&&publicationIntent.replacing===true);
    if (publication.state === 'publishing' || publication.state === 'awaiting_remote' || publication.state === 'awaiting_merge' || publication.state === 'merged' || publication.state === 'awaiting_deploy') {
      const currentOwner = owner;
      if (store.claimPublication && !store.claimPublication(parent.id, currentOwner, leaseMs, lane)) continue;
      if(store.claimPublication) activeLeases.add(parent.id);
      let mergeKnown = publication.state === 'awaiting_deploy' || publication.state === 'merged';
      try {
        if (replaying || !publication.prNumber && !publication.pr_number) {
          const candidate = lane && (store.candidate?.(parent.id, lane) || parent.candidates?.[lane]);
          if (!candidate) { results.push({ id: parent.id, state: 'awaiting_remote' }); continue; }
          const recovered = await startGuidePublication({ store, github, config, parent, lane, candidate, owner: currentOwner, leaseMs, claimed: true });
          results.push({ id: parent.id, state: recovered?.state || 'publishing' });
          continue;
        }
        const state = await github.reconcile({
          ...publication,
          slug: parent.slug,
          base_branch: config.branch,
          pr_number: publication.prNumber ?? publication.pr_number,
          head_sha: publication.headSha ?? publication.head_sha,
          base_sha: publication.baseSha ?? publication.base_sha,
          predecessorSha: publication.predecessorSha ?? publication.predecessor_sha,
          file_manifest: publication.file_manifest || publication.fileManifest,
          branch: publication.branch,
        });
        if (state.state === 'open') {
          const upgrade=choosePublicationCandidate(parent);
          if(publication.state==='awaiting_merge'&&publication.edition==='text'&&upgrade?.edition==='screenshots') {
            if(store.claimPublication&&!store.claimPublication(parent.id,currentOwner,leaseMs,upgrade.lane))continue;
            try {
              const upgraded=await startGuidePublication({store,github,config,parent,...upgrade,owner:currentOwner,leaseMs,claimed:true});
              results.push({id:parent.id,state:upgraded?.state||'publishing',edition:'screenshots'});
            } catch(error) {
              const replacementState=retryablePublicationError(error)?'awaiting_remote':'blocked';
              results.push({id:parent.id,state:replacementState,edition:'screenshots',error:String(error?.message||error).slice(0,1000)});
            }
            continue;
          }
          const candidate = store.candidate?.(parent.id, lane) || parent.candidates?.[lane];
          let metadata=candidate?.metadata||{};
          if(typeof metadata==='string') metadata=JSON.parse(metadata||'{}');
          const validation=candidate?.validation||metadata.validation||{};
          try {
            const checkedCandidate=await loadStoredCandidate(parent, candidate, lane);
            if (checkedCandidate.edition !== publication.edition) throw Object.assign(new Error('Stored candidate edition does not match the edition awaiting merge.'), { code: 'CANDIDATE_LANE_EDITION_MISMATCH' });
          } catch(error) {
            const code=error.code||'CANDIDATE_VALIDATION_REQUIRED';
            const message=String(error.message||error).slice(0,1000);
            store.setPublication?.(parent.id,currentOwner,{state:'blocked',lane,error:`${code}: ${message}`});
            results.push({id:parent.id,state:'blocked',lane,reason:code,error:message});
            continue;
          }
          const mergeState=await github.review({
            ...publication,
            validation:JSON.stringify(validation),
            pr_number:publication.prNumber??publication.pr_number,
            head_sha:publication.headSha??publication.head_sha,
            base_sha:publication.baseSha??publication.base_sha,
            predecessorSha:publication.predecessorSha??publication.predecessor_sha,
            file_manifest:publication.file_manifest||publication.fileManifest,
            branch:publication.branch,slug:parent.slug,base_branch:config.branch,
          }, {
            beforeMerge: () => {
              if (store.heartbeatPublication && !store.heartbeatPublication(parent.id, currentOwner, leaseMs)) {
                throw Error('Publication lease lost before merge.');
              }
            },
          });
          if(mergeState==='closed'||mergeState==='changed') {
            store.setPublication?.(parent.id,currentOwner,{state:'blocked',error:`Publication pull request ${mergeState}`});
            results.push({id:parent.id,state:'blocked',reason:mergeState});
            continue;
          }
          if(mergeState!=='merged') {
            if (publication.state !== 'awaiting_merge') store.setPublication?.(parent.id, currentOwner, { state: 'awaiting_merge' });
            results.push({ id: parent.id, state: 'awaiting_merge' });
            continue;
          }
          const afterMerge=await github.reconcile({
            ...publication,slug:parent.slug,base_branch:config.branch,
            pr_number:publication.prNumber??publication.pr_number,
            head_sha:publication.headSha??publication.head_sha,
            predecessorSha:publication.predecessorSha??publication.predecessor_sha,
            file_manifest:publication.file_manifest||publication.fileManifest,branch:publication.branch,
          });
          if(afterMerge.state!=='merged') { results.push({id:parent.id,state:'awaiting_merge'}); continue; }
          state.state='merged'; state.baseSha=afterMerge.baseSha;
        }
        if (state.state === 'closed' || state.state === 'missing' || state.state === 'head_changed' || state.state === 'base_changed' || state.state === 'candidate_changed') {
          const message = `Publication pull request ${state.state.replaceAll('_', ' ')}`;
          store.setPublication?.(parent.id, currentOwner, { state: 'blocked', error: message });
          guideEvent('error','publication_reconciliation_blocked',{...publicationFields(parent,publication),reason:state.state});
          results.push({ id: parent.id, state: 'blocked', reason: state.state });
          continue;
        }
        if (state.state !== 'merged') { results.push({ id: parent.id, state: 'awaiting_merge' }); continue; }
        const mergedCandidate = store.candidate?.(parent.id, lane) || parent.candidates?.[lane];
        try {
          const checkedCandidate = await loadStoredCandidate(parent, mergedCandidate, lane);
          if (checkedCandidate.edition !== publication.edition) throw Object.assign(new Error('Stored candidate edition does not match the edition merged to the branch.'), { code: 'CANDIDATE_LANE_EDITION_MISMATCH' });
        } catch (error) {
          const code = error.code || 'CANDIDATE_VALIDATION_REQUIRED';
          const message = String(error.message || error).slice(0, 1000);
          store.setPublication?.(parent.id, currentOwner, { state: 'blocked', lane, error: `${code}: ${message}` });
          results.push({ id: parent.id, state: 'blocked', lane, reason: code, error: message });
          continue;
        }
        if (publication.state !== 'awaiting_deploy' && publication.state !== 'merged') {
          guideEvent('info','publication_merge_known',{...publicationFields(parent,publication),mergeSha:state.mergeCommitSha||state.baseSha||null});
        }
        store.setPublication?.(parent.id, currentOwner, { state: 'awaiting_deploy', mergedBaseSha: state.baseSha || null });
        mergeKnown = true;
        const url = new URL(`/auth/${parent.slug}`, config.publicBase);
        url.searchParams.set('__guide_publication_check', publication.version || String(Date.now()));
        const response = await fetcher(url, { redirect: 'follow', signal: AbortSignal.timeout(15000), headers: { accept: 'text/html', 'cache-control': 'no-cache, no-store', pragma: 'no-cache' } });
        if (!response.ok) {
          if(publication.state!=='awaiting_deploy') guideEvent('info','publication_deploy_pending',{...publicationFields(parent,publication),httpStatus:response.status});
          results.push({ id: parent.id, state: 'awaiting_deploy' }); continue;
        }
        const html = await response.text();
        const expected = { jobId: parent.id, providerId: parent.provider_id, edition: publication.edition, version: publication.version };
        if (!liveGuideMatches(html, expected)) {
          if(publication.state!=='awaiting_deploy') guideEvent('info','publication_deploy_pending',{...publicationFields(parent,publication),marker:'stale'});
          results.push({ id: parent.id, state: 'awaiting_deploy' }); continue;
        }
        store.setPublication?.(parent.id, currentOwner, {
          state: 'confirmed', lane, edition: publication.edition, version: publication.version,
          pr_number: publication.prNumber ?? publication.pr_number, pr_url: publication.prUrl ?? publication.pr_url,
          head_sha: publication.headSha ?? publication.head_sha, base_sha: publication.baseSha ?? publication.base_sha,
          predecessorSha: publication.predecessorSha ?? publication.predecessor_sha,
          mergedBaseSha: state.baseSha || null, branch: publication.branch,
          file_manifest: publication.file_manifest, slug:parent.slug, title:parent.name,
          url:`${config.publicBase}/auth/${parent.slug}`, result:publication.result||null, error: null,
        });
        guideEvent('info','publication_live_confirmed',publicationFields(parent,publication));
        results.push({ id: parent.id, state: 'confirmed', edition: publication.edition, version: publication.version });
      } catch (error) {
        if (store.heartbeatPublication && !store.heartbeatPublication(parent.id, currentOwner, leaseMs)) continue;
        const state = mergeKnown ? 'awaiting_deploy' : retryablePublicationError(error) ? 'awaiting_remote' : 'blocked';
        store.setPublication?.(parent.id, currentOwner, { state, error: String(error?.message || error).slice(0, 1000) });
        results.push({ id: parent.id, state });
      }
      continue;
    }

    const next = choosePublicationCandidate(parent);
    if (!next) continue;
    try {
      const started = await startGuidePublication({ store, github, config, parent, ...next, owner, leaseMs });
      results.push({ id: parent.id, state: started?.state || 'publishing', edition: next.edition });
    } catch (error) {
      results.push({ id: parent.id, state: retryablePublicationError(error) ? 'awaiting_remote' : 'blocked', edition: next.edition, error: String(error?.message || error).slice(0, 1000) });
    }
  }
  } finally { clearInterval(leaseTimer); }
  return results;
}
