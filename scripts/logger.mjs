// Docker-style structured logger for career-hub scripts.
//
// Format: [TIMESTAMP] [LEVEL] [COMPONENT] message
// - TIMESTAMP: ISO 8601 (YYYY-MM-DDTHH:mm:ss.sssZ)
// - LEVEL: DEBUG, INFO, WARN, ERROR
// - COMPONENT: Script name or custom component identifier
//
// Color coding for TTY output:
// - INFO: blue
// - WARN: yellow
// - ERROR: red
// - DEBUG: gray
//
// Usage:
//   import { createLogger } from './logger.mjs';
//   const log = createLogger('my-script');
//   log.info('Processing files...');
//   log.warn('Using fallback value');
//   log.error('Failed to process', { file: 'foo.ts' });
//   log.debug('Detailed state', { count: 42 });

const LEVELS = {
  DEBUG: 0,
  INFO: 1,
  WARN: 2,
  ERROR: 3,
};

const COLORS = {
  reset: '\x1b[0m',
  gray: '\x1b[90m',
  blue: '\x1b[34m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  green: '\x1b[32m',
};

const LEVEL_COLORS = {
  DEBUG: COLORS.gray,
  INFO: COLORS.blue,
  WARN: COLORS.yellow,
  ERROR: COLORS.red,
};

function isTty() {
  return process.stdout.isTTY && process.env.TERM !== 'dumb';
}

function timestamp() {
  return new Date().toISOString();
}

function colorize(level, text) {
  if (!isTty()) return text;
  const color = LEVEL_COLORS[level];
  return `${color}${text}${COLORS.reset}`;
}

function format(level, component, message, context = null) {
  const parts = [
    `[${timestamp()}]`,
    colorize(level, level.padEnd(5)),
    `[${component}]`,
    message,
  ];
  if (context) {
    parts.push(JSON.stringify(context));
  }
  return parts.join(' ');
}

class Logger {
  constructor(component, minLevel = LEVELS.INFO) {
    this.component = component;
    this.minLevel = minLevel;
  }

  setLevel(level) {
    this.minLevel = LEVELS[level];
  }

  shouldLog(level) {
    return LEVELS[level] >= this.minLevel;
  }

  debug(message, context = null) {
    if (this.shouldLog('DEBUG')) {
      console.log(format('DEBUG', this.component, message, context));
    }
  }

  info(message, context = null) {
    if (this.shouldLog('INFO')) {
      console.log(format('INFO', this.component, message, context));
    }
  }

  warn(message, context = null) {
    if (this.shouldLog('WARN')) {
      console.warn(format('WARN', this.component, message, context));
    }
  }

  error(message, context = null) {
    if (this.shouldLog('ERROR')) {
      console.error(format('ERROR', this.component, message, context));
    }
  }

  // Convenience method for step progress
  step(index, total, message) {
    this.info(`[${index}/${total}] ${message}`);
  }

  // Convenience method for job start/end
  jobStart(name, scope = 'repo-wide') {
    this.info(`Starting: ${scope} | ${name}`);
  }

  jobEnd(name, scope, result) {
    const status = this.jobStatus(result.code, result.tail);
    this.info(`${status} ${scope} | ${name} (${result.ms}ms)`);
  }

  jobStatus(code, tail = '') {
    return this.isSkipped(tail) ? 'NOT RUN' : code === 0 ? 'ok' : 'FAIL';
  }

  // Colorized status tag for orchestrator results
  statusTag(code, tail = '') {
    const status = this.tagStatus(code, tail);
    const color = this.tagColor(code, tail);
    if (!isTty()) return status;
    return `${color}${status}${COLORS.reset}`;
  }

  tagStatus(code, tail = '') {
    return this.isSkipped(tail) ? '[SKIP]' : code === 0 ? '[OK]' : '[FAIL]';
  }

  tagColor(code, tail = '') {
    return this.isSkipped(tail)
      ? COLORS.yellow
      : code === 0
        ? COLORS.green
        : COLORS.red;
  }

  isSkipped(tail = '') {
    return tail?.includes('not run because');
  }
}

export function createLogger(component, level = 'INFO') {
  return new Logger(component, LEVELS[level]);
}
