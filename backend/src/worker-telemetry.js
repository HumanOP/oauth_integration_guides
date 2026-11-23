const SLOW_TOOL_MS = 5_000;
const RECENT_EVENT_LIMIT = 40;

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
  if (text.some(part => /timed?\s*out|timeout/i.test(part))) return 'timeout';
  return 'tool_error';
}

function toolName(value) {
  return typeof value === 'string' && /^[a-z][a-z0-9_]{0,63}$/i.test(value) ? value : 'unknown';
}

export function guideTelemetry({ jobId, logger, now = Date.now }) {
  const recent = [];
  const summaries = [];
  const starts = new Map();
  let phase, started, failures, successful, failed, slow, tokens;

  function remember(event) {
    recent.push({at: new Date(now()).toISOString(), phase, ...event});
    if (recent.length > RECENT_EVENT_LIMIT) recent.shift();
  }

  function finish() {
    if (!phase) return;
    const summary = {
      at: new Date(now()).toISOString(), phase, durationMs: now() - started,
      successful, failed, slow, tokens,
      repeated: [...failures].filter(([, count]) => count > 1).map(([key, count]) => ({key, count})),
    };
    summaries.push(summary);
    logger.info(`[guide-phase] job=${jobId} ${JSON.stringify(summary)}`);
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
      logger.info(`[guide-compaction] job=${jobId} ${JSON.stringify({phase, durationMs})}`);
      return;
    }
    const tool = toolName(item.tool);
    const reason = errorReason(item);
    if (reason) failed++;
    else successful++;
    if (durationMs >= SLOW_TOOL_MS) slow++;
    remember({event: 'tool', tool, durationMs, outcome: reason || 'ok'});
    if (!reason && !(durationMs >= SLOW_TOOL_MS)) return;
    const outcome = reason || 'slow';
    const key = `${tool}:${outcome}`;
    const count = (failures.get(key) || 0) + 1;
    failures.set(key, count);
    if (count === 1) logger.warn(`[guide-tool] job=${jobId} ${JSON.stringify({phase, tool, durationMs, outcome})}`);
  }

  function lines(includeRecent) {
    return [...summaries, ...(includeRecent ? recent : [])].map(event => JSON.stringify(event)).join('\n') + '\n';
  }

  return {start, observe, finish, lines};
}
