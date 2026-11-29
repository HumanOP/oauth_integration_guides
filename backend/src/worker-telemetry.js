import { createHash } from 'node:crypto';

const SLOW_TOOL_MS = 5_000;
const RECENT_EVENT_LIMIT = 40;
const GUIDE_STATUS_INTERVAL_MS = 10_000;
const QUIET_WARNING_MS = 120_000;
const operationLabels = new Map([
  ['commandExecution', 'Running a local command'],
  ['webSearch', 'Searching the web'],
  ['reasoning', 'Reasoning'],
  ['agentMessage', 'Writing a response'],
  ['fileChange', 'Writing files'],
  ['contextCompaction', 'Compacting context'],
]);
const failureLabels = {
  profile_busy: 'Browser profile is busy',
  sign_in_rejected: 'Sign-in was rejected',
  page_did_not_advance: 'Page did not advance',
  target_missing: 'Expected control was not found',
  target_ambiguous: 'More than one control matched',
  target_not_visible: 'Control was outside the visible page',
  viewport_mismatch: 'Screenshot viewport size did not match',
  dns_error: 'DNS lookup failed',
  connection_error: 'Network connection failed',
  timeout: 'Tool timed out',
  tool_error: 'Tool reported a failure',
};
const captureFailureLabels = {
  INVALID_CAPTURE_INPUT: 'Screenshot inputs were invalid',
  CAPTURE_REDACTION_UNAVAILABLE: 'A screenshot mask could not be applied',
  CAPTURE_TARGET_SELECTOR_INVALID: 'Screenshot target selector was invalid',
  CAPTURE_TARGET_AMBIGUOUS: 'More than one screenshot target matched',
  CAPTURE_TARGET_UNAVAILABLE: 'Screenshot target was unavailable',
  CAPTURE_PAGE_CHANGED: 'Page changed during screenshot capture',
  CAPTURE_BROWSER_FAILED: 'Playwright could not take the screenshot',
  INVALID_CAPTURE_OUTPUT: 'Playwright returned an invalid screenshot or measurement',
};

function phaseLabel(phase) {
  if (phase === 'authoring') return 'Provider and Composio research';
  if (phase === 'cleanup') return 'Browser cleanup';
  const repair = /^repair-(\d+)$/.exec(phase || '');
  return repair ? `Candidate review repair ${repair[1]}` : phase || 'Guide work';
}

function elapsed(value) {
  const seconds = Math.max(0, Math.round(value / 1000));
  return seconds >= 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${seconds}s`;
}

function errorText(item) {
  const content = item.result?.content;
  return [
    typeof item.error === 'string' ? item.error : item.error?.message,
    ...(Array.isArray(content) ? content
      .filter(part => part?.type === 'text' && typeof part.text === 'string')
      .slice(0, 3)
      .map(part => part.text.slice(0, 500)) : []),
  ].filter(Boolean);
}

function errorReason(item, text) {
  const failed = item.status === 'failed' || item.error || item.result?.isError ||
    text.some(part => /^\s*(?:###\s+Error\b|Error:)/i.test(part));
  if (!failed) return null;
  if (item.tool === 'capture_step') {
    const code = text.map(part => part.match(/\b((?:INVALID_CAPTURE|CAPTURE)_[A-Z_]+)\b/)?.[1])
      .find(code => Object.hasOwn(captureFailureLabels, code));
    if (code) return code;
  }
  if (text.some(part => /browser is already in use|profile (?:is )?(?:busy|locked)/i.test(part))) return 'profile_busy';
  if (text.some(part => /errorGoogleAccount|sign.in (?:failed|rejected)|login (?:failed|rejected)/i.test(part))) return 'sign_in_rejected';
  if (text.some(part => /page did not (?:advance|change)/i.test(part))) return 'page_did_not_advance';
  if (text.some(part => /exactly one element; found 0\b/i.test(part))) return 'target_missing';
  if (text.some(part => /exactly one element; found [2-9]\b|exactly one element; found \d{2,}\b/i.test(part))) return 'target_ambiguous';
  if (text.some(part => /target is not visibly present in the screenshot viewport/i.test(part))) return 'target_not_visible';
  if (text.some(part => /expected 1600x900, got/i.test(part))) return 'viewport_mismatch';
  if (text.some(part => /\b(?:ENOTFOUND|EAI_AGAIN|ERR_NAME_NOT_RESOLVED)\b/i.test(part))) return 'dns_error';
  if (text.some(part => /\b(?:ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|ERR_CONNECTION_[A-Z_]+|ERR_QUIC_PROTOCOL_ERROR)\b|network request failed|fetch failed/i.test(part))) return 'connection_error';
  if (text.some(part => /timed?\s*out|timeout/i.test(part))) return 'timeout';
  return 'tool_error';
}

function safeErrorDetail(text, reason) {
  const detail = text.join(' ');
  const stage = detail.match(/\bcapture-stage=(locate|scroll|measure|mask-before|mask-after|screenshot)\b/)?.[1];
  const mask = detail.match(/\bmask-result=(no-match|multiple-matches|hidden)\b/)?.[1];
  if (stage || mask) return {stage,mask};
  if (reason !== 'tool_error') return;
  if (/detached|not attached to the DOM/i.test(detail)) return {reason:'element-detached'};
  if (/intercepts pointer events|obscured/i.test(detail)) return {reason:'click-obscured'};
  if (/strict mode|multiple elements/i.test(detail)) return {reason:'ambiguous-target'};
  if (/target.*closed|page.*closed|context.*closed/i.test(detail)) return {reason:'browser-context-closed'};
  if (/invalid selector|unknown engine/i.test(detail)) return {reason:'invalid-selector'};
  return {reason:detail ? 'unclassified-tool-response' : 'no-error-detail-returned'};
}

export function captureReceiptRef(step) {
  if (typeof step !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(step)) return;
  return createHash('sha256').update(step).digest('hex').slice(0,16);
}

function captureCallRef(item) {
  if (item.arguments?.step) return captureReceiptRef(item.arguments.step);
  const content = item.result?.content;
  for (const part of Array.isArray(content) ? content : []) {
    if (part?.type !== 'text' || typeof part.text !== 'string' || part.text.length > 1024) continue;
    const step=part.text.match(/"screenshot"\s*:\s*"\.capture-tmp\/screenshots\/([a-z0-9_-]+)\.png"/)?.[1];
    if (step) return captureReceiptRef(step);
  }
}

function toolName(value) {
  return typeof value === 'string' && /^[a-z][a-z0-9_]{0,63}$/i.test(value) ? value : 'unknown';
}

export function guideTelemetry({ report, now = Date.now, onFailure = () => {} }) {
  const recent = [];
  const summaries = [];
  const starts = new Map();
  const captureCalls = [];
  const toolFailures = [];
  let captureDispatches = 0, browserEvents = 0, webSearches = 0;
  let phase, started, failures, successful, failed, slow, tokens, captures, captureFailures;
  let lastActivity, lastNetworkError, warnedQuiet, statusTimer;

  function remember(event) {
    recent.push({at: new Date(now()).toISOString(), phase: phaseLabel(phase), ...event});
    if (recent.length > RECENT_EVENT_LIMIT) recent.shift();
  }

  function finish() {
    if (!phase) return;
    clearInterval(statusTimer);
    const summary = {
      at: new Date(now()).toISOString(), phase: phaseLabel(phase), durationMs: now() - started,
      successful, failed, slow, tokens, captures, captureFailures, lastNetworkError,
      exceptions: [...failures].map(([key, details]) => ({key, ...details})),
    };
    summaries.push(summary);
    report('info',summary.phase, [`Ended after ${elapsed(summary.durationMs)}`,
      failed && `${failed} tool failure${failed === 1 ? '' : 's'}`,
      captures && `${captures-captureFailures}/${captures} screenshots captured`].filter(Boolean).join(' · '));
    phase = undefined;
  }

  function start(name) {
    finish();
    phase = name;
    started = now();
    failures = new Map();
    starts.clear();
    successful = failed = slow = 0;
    tokens = undefined;
    captures = captureFailures = 0;
    lastActivity = null;
    lastNetworkError = null;
    warnedQuiet = false;
    report('info',phaseLabel(phase),'Started');
    statusTimer = setInterval(pulse, GUIDE_STATUS_INTERVAL_MS);
    statusTimer.unref();
  }

  function pulse() {
    if (!phase) return false;
    const at = now();
    const quiet = Math.max(0,at-(lastActivity ?? started));
    const quietWarning = quiet >= QUIET_WARNING_MS && !warnedQuiet;
    if (quietWarning) warnedQuiet = true;
    const active = [...starts.values()].at(-1);
    const activity = quiet >= QUIET_WARNING_MS ? `No Codex updates for ${elapsed(quiet)}`
      : active?.label ? `${active.label} · ${elapsed(at-active.at)}`
      : lastActivity === null ? 'Waiting for Codex to respond'
      : 'Codex is active';
    report(quietWarning?'warn':'status',phaseLabel(phase),[
      activity, `${elapsed(at-started)} in phase`,
      quiet >= QUIET_WARNING_MS && active?.label && `Last operation: ${active.label}`,
    ].filter(Boolean).join(' · '));
    return true;
  }

  function observe({method, params}) {
    if (!phase) return;
    const item = params?.item;
    if (method === 'item/started' || method === 'item/completed' || method === 'turn/started' ||
        method === 'turn/completed' || /^item\/[^/]+\/(?:delta|progress|outputDelta)$/.test(method ?? '')) {
      if (warnedQuiet) report('info',phaseLabel(phase),'Codex updates resumed');
      lastActivity = now();
      warnedQuiet = false;
    }
    if (method === 'item/started' && item?.id) {
      const label = item.type==='mcpToolCall' ? toolName(item.tool) : operationLabels.get(item.type);
      if (label === 'capture_step') captureDispatches++;
      if (label || item.type==='mcpToolCall') starts.set(item.id,{at:now(),label:label==='unknown' ? null : label,
        capture:label==='capture_step'?captureCallRef(item):undefined});
      return;
    }
    if (method === 'thread/tokenUsage/updated') {
      const total = params.tokenUsage?.total?.totalTokens;
      const last = params.tokenUsage?.last?.totalTokens;
      if (Number.isSafeInteger(total) || Number.isSafeInteger(last)) {
        tokens = {
          total: Number.isSafeInteger(total) ? total : undefined,
          last: Number.isSafeInteger(last) ? last : undefined,
        };
      }
      return;
    }
    if (method !== 'item/completed' || !item) return;

    const prior = starts.get(item.id);
    const began = prior?.at;
    starts.delete(item.id);
    if (item.type === 'webSearch') webSearches++;
    if (item.type !== 'mcpToolCall' && item.type !== 'contextCompaction') return;
    const durationMs = typeof item.durationMs === 'number' && Number.isFinite(item.durationMs) && item.durationMs >= 0
      ? Math.round(item.durationMs)
      : began === undefined ? undefined : now() - began;
    if (item.type === 'contextCompaction') {
      remember({event: 'context_compaction', durationMs});
      report('info',phaseLabel(phase),`Context compacted · ${durationMs === undefined ? 'duration unavailable' : elapsed(durationMs)}`);
      return;
    }
    const tool = toolName(item.tool);
    const content = errorText(item);
    const reason = errorReason(item,content);
    const detail = reason ? safeErrorDetail(content,reason) : undefined;
    if (tool.startsWith('browser_')) browserEvents++;
    if (reason==='dns_error'||reason==='connection_error') lastNetworkError={reason,at:now()};
    if (tool === 'capture_step') {
      captures++;
      if (reason) captureFailures++;
      captureCalls.push({ref:captureCallRef(item) ?? prior?.capture,phase:phaseLabel(phase),
        durationMs,outcome:reason ?? 'ok',detail});
      if (captureCalls.length > 80) captureCalls.shift();
    }
    if (reason) {
      toolFailures.push({tool,code:reason,phase:phaseLabel(phase),durationMs,detail});
      if (toolFailures.length > 40) toolFailures.shift();
    }
    if (reason) failed++;
    else successful++;
    if (durationMs >= SLOW_TOOL_MS) slow++;
    remember({event: 'tool', tool, durationMs, outcome: reason || 'ok', detail});
    if (!reason && !(durationMs >= SLOW_TOOL_MS)) return;
    const outcome = reason || 'slow';
    const key = `${tool}:${outcome}`;
    const previous = failures.get(key);
    if (previous) {
      previous.count++;
      return;
    }
    failures.set(key, {count:1, firstAt:new Date(now()).toISOString(), firstDurationMs:durationMs});
    if (reason) onFailure({tool,code:reason,phase:phaseLabel(phase),durationMs,detail});
    report(reason?'warn':'debug',phaseLabel(phase),[
      reason ? (captureFailureLabels[reason] ?? failureLabels[reason]) : 'Slow tool call', tool==='unknown' ? '' : tool,
      durationMs >= 1000 ? elapsed(durationMs) : '',
    ].filter(Boolean).join(' · '));
  }

  function lines(includeRecent) {
    return [...summaries, ...(includeRecent ? recent : [])].map(event => JSON.stringify(event)).join('\n') + '\n';
  }

  function captureDiagnostics() {
    const totals = { attempts: 0, failed: 0, failures: {} };
    for (const summary of summaries) {
      totals.attempts += summary.captures;
      totals.failed += summary.captureFailures;
      for (const { key, count } of summary.exceptions) {
        if (!key.startsWith('capture_step:') || key === 'capture_step:slow') continue;
        const code = key.slice('capture_step:'.length);
        totals.failures[code] = (totals.failures[code] ?? 0) + count;
      }
    }
    return totals;
  }

  return {start, observe, finish, lines, pulse, captureDiagnostics,
    jobDiagnostics:()=>({captureDispatches,browserEvents,webSearches,captures:captureDiagnostics(),captureCalls,toolFailures})};
}
