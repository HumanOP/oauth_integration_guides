function write(level, args) {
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

export function guideLog(job, sink = console) {
  const label = `${job.slug || job.provider_id || 'guide'}/${job.id.slice(0, 8)}`;
  return (level, phase, message) => {
    if (level === 'debug' && process.env.GUIDE_LOG_LEVEL !== 'debug') return;
    sink[level](`${localTime.format(new Date())} ${level.toUpperCase().padEnd(5)} ${label} · ${phase} · ${message}`);
  };
}
