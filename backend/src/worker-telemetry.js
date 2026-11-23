const SLOW_TOOL_MS = 5_000;
const RECENT_EVENT_LIMIT = 40;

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

function errorReason(item) {
  const content = item.result?.content;
  const text = [
    typeof item.error === 'string' ? item.error : item.error?.message,
    ...(Array.isArray(content) ? content
      .filter(part => part?.type === 'text' && typeof part.text === 'string')
      .slice(0, 3)
      .map(part => part.text.slice(0, 500)) : []),
  ].filter(Boolean);
  const failed = item.status === 'failed' || item.error || item.result?.isError ||
    text.some(part => /^\s*(?:###\s+Error\b|Error:)/i.test(part));
  if (!failed) return null;
  if (text.some(part => /browser is already in use|profile (?:is )?(?:busy|locked)/i.test(part))) return 'profile_busy';
  if (text.some(part => /errorGoogleAccount|sign.in (?:failed|rejected)|login (?:failed|rejected)/i.test(part))) return 'sign_in_rejected';
  if (text.some(part => /page did not (?:advance|change)/i.test(part))) return 'page_did_not_advance';
  if (text.some(part => /exactly one element; found 0\b/i.test(part))) return 'target_missing';
  if (text.some(part => /exactly one element; found [2-9]\b|exactly one element; found \d{2,}\b/i.test(part))) return 'target_ambiguous';
  if (text.some(part => /target is not visibly present in the screenshot viewport/i.test(part))) return 'target_not_visible';
  if (text.some(part => /expected 1600x900, got/i.test(part))) return 'viewport_mismatch';
  if (text.some(part => /timed?\s*out|timeout/i.test(part))) return 'timeout';
  return 'tool_error';
}

function toolName(value) {
  return typeof value === 'string' && /^[a-z][a-z0-9_]{0,63}$/i.test(value) ? value : 'unknown';
}

export function guideTelemetry({ report, now = Date.now }) {
  const recent = [];
  const summaries = [];
  const starts = new Map();
  let phase, started, failures, successful, failed, slow, tokens, captures, captureFailures;

  function remember(event) {
    recent.push({at: new Date(now()).toISOString(), phase: phaseLabel(phase), ...event});
    if (recent.length > RECENT_EVENT_LIMIT) recent.shift();
  }

  function finish() {
    if (!phase) return;
    const summary = {
      at: new Date(now()).toISOString(), phase: phaseLabel(phase), durationMs: now() - started,
      successful, failed, slow, tokens,
      exceptions: [...failures].map(([key, details]) => ({key, ...details})),
    };
    summaries.push(summary);
    const repeats = summary.exceptions.filter(({count}) => count > 1).map(({key,count})=>`${key} ×${count}`);
    report('info',summary.phase, [elapsed(summary.durationMs),`${successful} tool calls succeeded`,`${failed} failed`,
      slow ? `${slow} slow` : '', repeats.length ? `repeated: ${repeats.join(', ')}` : ''].filter(Boolean).join(' · '));
    if (captures) {
      report('info','Capture',`${captures-captureFailures} succeeded · ${captureFailures} failed`);
    }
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
  }

  function observe({method, params}) {
    if (!phase) return;
    const item = params?.item;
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
    if (item?.type !== 'mcpToolCall' && item?.type !== 'contextCompaction') return;
    if (method === 'item/started' && item.id) {
      starts.set(item.id, now());
      return;
    }
    if (method !== 'item/completed') return;

    const began = starts.get(item.id);
    starts.delete(item.id);
    const durationMs = typeof item.durationMs === 'number' && Number.isFinite(item.durationMs) && item.durationMs >= 0
      ? Math.round(item.durationMs)
      : began === undefined ? undefined : now() - began;
    if (item.type === 'contextCompaction') {
      remember({event: 'context_compaction', durationMs});
      report('info',phaseLabel(phase),`Context compacted · ${durationMs === undefined ? 'duration unavailable' : elapsed(durationMs)}`);
      return;
    }
    const tool = toolName(item.tool);
    const reason = errorReason(item);
    if (tool === 'capture_step') {
      captures++;
      if (reason) captureFailures++;
    }
    if (reason) failed++;
    else successful++;
    if (durationMs >= SLOW_TOOL_MS) slow++;
    remember({event: 'tool', tool, durationMs, outcome: reason || 'ok'});
    if (!reason && !(durationMs >= SLOW_TOOL_MS)) return;
    const outcome = reason || 'slow';
    const key = `${tool}:${outcome}`;
    const previous = failures.get(key);
    if (previous) {
      previous.count++;
      return;
    }
    failures.set(key, {count:1, firstAt:new Date(now()).toISOString(), firstDurationMs:durationMs});
    report(reason?'warn':'debug',phaseLabel(phase),[`${tool} · ${outcome}`,durationMs === undefined ? '' : elapsed(durationMs)].filter(Boolean).join(' · '));
  }

  function lines(includeRecent) {
    return [...summaries, ...(includeRecent ? recent : [])].map(event => JSON.stringify(event)).join('\n') + '\n';
  }

  return {start, observe, finish, lines};
}
