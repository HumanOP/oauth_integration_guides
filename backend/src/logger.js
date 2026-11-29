function write(level, args) {
  clearGuideStatus(process.stdout);
  console[level](`[${new Date().toISOString()}]`, ...args);
}

export const log = {
  info: (...args) => write('info', args),
  warn: (...args) => write('warn', args),
  error: (...args) => write('error', args),
  debug: (...args) => {
    if (process.env.GUIDE_LOG_LEVEL === 'debug') write('debug', args);
  },
};

const localTime = new Intl.DateTimeFormat('en-GB', { timeStyle: 'medium', hourCycle: 'h23' });
const REDIRECTED_STATUS_INTERVAL_MS = 60_000;
const streamsWithStatus = new WeakSet();

function clearGuideStatus(stream) {
  if (!stream || !streamsWithStatus.delete(stream)) return;
  stream.write('\r\x1b[2K');
}

export function guideLog(job, sink = console, { stream = sink === console ? process.stdout : null, now = Date.now } = {}) {
  const label = `${job.slug || job.provider_id || 'guide'}/${job.id.slice(0, 8)}${job.lane ? `/${job.lane}#${job.attempts}` : ''}`;
  let lastStatus;
  return (level, phase, message) => {
    if (level === 'debug' && process.env.GUIDE_LOG_LEVEL !== 'debug') return;
    const at = now();
    if (level === 'status' && stream?.isTTY) {
      const line = `${label} · ${phase} · ${message}`;
      clearGuideStatus(stream);
      stream.write(line.slice(0, (stream.columns || 100) - 1));
      streamsWithStatus.add(stream);
      return;
    }
    if (level === 'status' && lastStatus?.phase === phase && at - lastStatus.at < REDIRECTED_STATUS_INTERVAL_MS) return;
    if (level === 'status') lastStatus = { phase, at };
    if (message === 'Started') lastStatus = undefined;
    clearGuideStatus(stream);
    const severity = level === 'status' ? 'info' : level;
    sink[severity](`${localTime.format(new Date(at))} ${severity.toUpperCase().padEnd(5)} ${label} · ${phase} · ${message}`);
  };
}

export function guideEvent(level, event, fields) {
  log[level]('[guide]', JSON.stringify({ event, ...fields }));
}
