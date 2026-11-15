function write(level, args) {
  console[level](`[${new Date().toISOString()}]`, ...args);
}

export const log = {
  info: (...args) => write('info', args),
  warn: (...args) => write('warn', args),
  error: (...args) => write('error', args),
};
