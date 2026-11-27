import { execFileSync } from 'node:child_process';

// macOS-only: pmset reports both full wakes and maintenance dark wakes.
export function sleepAcrossLease(log, {leaseUntil, leaseMs, observedAt}) {
  const lastRenewal = leaseUntil - leaseMs;
  let asleepAt, lastSleepAt, interval;
  for (const line of log.split('\n')) {
    const record = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{4})\s+(Sleep|Wake|DarkWake)\s+(.*)$/.exec(line);
    if (!record) continue;
    const [, date, time, offset, event, detail] = record;
    const at = Date.parse(`${date}T${time}${offset.slice(0,3)}:${offset.slice(3)}`);
    if (!Number.isFinite(at) || at > observedAt) continue;
    if (event === 'Sleep' && detail.startsWith('Entering Sleep state')) {
      asleepAt ??= at;
      lastSleepAt = at;
      interval = undefined;
    } else if (event === 'DarkWake' && /^DarkWake from\b/.test(detail) && lastSleepAt !== undefined) {
      interval = {asleepAt:lastSleepAt,wokeAt:at,maintenance:true};
    } else if (event === 'Wake' && /^(?:Wake from|DarkWake to FullWake)\b/.test(detail)) {
      const start = asleepAt >= lastRenewal ? asleepAt : lastSleepAt;
      interval = start !== undefined && at >= start ? {asleepAt:start,wokeAt:at} : undefined;
      asleepAt = undefined;
      lastSleepAt = undefined;
    }
  }
  if (interval && interval.asleepAt >= lastRenewal && interval.asleepAt <= leaseUntil &&
      interval.wokeAt >= leaseUntil && observedAt - interval.wokeAt <= leaseMs / 3) return interval;
  return null;
}

export function detectMacSleep(options) {
  if (process.platform !== 'darwin') return null;
  try {
    const log = execFileSync('/usr/bin/pmset', ['-g', 'log'], {
      encoding:'utf8', timeout:3500, maxBuffer:16*1024*1024, stdio:['ignore','pipe','ignore'],
    });
    return sleepAcrossLease(log, options);
  } catch {
    return null;
  }
}
