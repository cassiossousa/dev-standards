import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { createLogger } from './logger.mjs';
import { resolveRootArg } from './repo-root.mjs';

const log = createLogger('check-failure-masking');

// Gate: no "failed-but-marked-successful" patterns in text surfaces.
// Dependency-free mirror of @cassioss/eslint-plugin's no-failure-masking
// text checks, so repos without ESLint (and file types ESLint only
// stub-parses) get the same hard ban:
//   - workflows: continue-on-error: true, || true / || : / || exit 0 /
//     || return 0, set +e, if-no-files-found: warn|ignore
//   - shell/hooks/Makefile: || true / || : / || exit 0 / || return 0,
//     set +e
//   - package.json scripts: the same || masks
//   - html: empty inline `catch (e) {}` in <script> blocks
// Keep the patterns in sync with the plugin rule; this file and its spec
// are exempt because they necessarily contain the pattern strings.

const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'coverage',
  '.git',
  '.standards',
  '.stryker-tmp',
  '.next',
  '.turbo',
  '.cache',
  '.output',
  '.wxt',
  '.vercel',
  '.memlab',
  '.lighthouseci',
  'playwright-report',
  'test-results',
  'generated',
  // Python envs/caches - third-party shell scripts are not repo code.
  '.venv',
  'venv',
  '.tox',
  '.nox',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
]);

const SELF = /(?:^|\/)check-failure-masking(?:\.spec)?\.mjs$/;

function isWorkflowFile(rel) {
  return /(?:^|\/)\.github\/workflows\/[^/]+\.ya?ml$/i.test(rel);
}

function isShellFile(rel) {
  const base = rel.split('/').pop();
  return (
    /\.(?:sh|bash|zsh)$/i.test(base) ||
    base === 'Makefile' ||
    base.endsWith('.mk') ||
    /(?:^|\/)\.husky\/(?!_)/.test(rel)
  );
}

function isPackageJson(rel) {
  return rel.split('/').pop() === 'package.json';
}

function isHtmlFile(rel) {
  return /\.html?$/i.test(rel);
}

const TEXT_RULES = [
  {
    messageId: 'continueOnError',
    pattern: /continue-on-error\s*:\s*['"]?true\b/g,
    appliesTo: isWorkflowFile,
    message: 'continue-on-error: true reports a failed step/job as successful',
  },
  {
    messageId: 'shellMask',
    pattern: /\|\|\s*(?:true|:|exit\s+0|return\s+0)(?![\w])/g,
    appliesTo: (rel) =>
      isWorkflowFile(rel) || isShellFile(rel) || isPackageJson(rel),
    message: '"|| ..." masks the command exit status',
  },
  {
    messageId: 'ifNoFilesWarn',
    pattern: /if-no-files-found\s*:\s*warn\b/g,
    appliesTo: isWorkflowFile,
    message: 'if-no-files-found: warn lets a missing artifact pass silently',
  },
  {
    messageId: 'ifNoFilesIgnore',
    pattern: /if-no-files-found\s*:\s*ignore\b/g,
    appliesTo: isWorkflowFile,
    message: 'if-no-files-found: ignore discards a missing artifact',
  },
  {
    messageId: 'setPlusE',
    pattern: /\bset\s+\+e\b/g,
    appliesTo: (rel) => isShellFile(rel) || isWorkflowFile(rel),
    message: 'set +e disables errexit for everything that follows',
  },
];

// GitHub expression spans (${{ ... }}) are boolean logic, not shell -
// blank them (length-preserving) before scanning. indexOf-based: a
// lazy-regex version backtracks polynomially on inputs dense with `${{`.
function maskGithubExpressions(text) {
  let result = '';
  let cursor = 0;
  for (;;) {
    const start = text.indexOf('${{', cursor);
    if (start === -1) return result + text.slice(cursor);
    const end = text.indexOf('}}', start + 3);
    if (end === -1) return result + text.slice(cursor);
    result += text.slice(cursor, start) + ' '.repeat(end + 2 - start);
    cursor = end + 2;
  }
}

function skipTrivia(text, i) {
  for (;;) {
    while (i < text.length && /\s/.test(text[i] ?? '')) i += 1;
    if (text.startsWith('//', i)) {
      const newline = text.indexOf('\n', i + 2);
      i = newline === -1 ? text.length : newline;
      continue;
    }
    if (text.startsWith('/*', i)) {
      const close = text.indexOf('*/', i + 2);
      i = close === -1 ? text.length : close + 2;
      continue;
    }
    return i;
  }
}

// "catch (params) { <only trivia> }" matched manually - a single regex
// with adjacent \s* slots backtracks polynomially on space runs.
function scanEmptyInlineCatch(text) {
  const matches = [];
  for (const match of text.matchAll(/\bcatch\b/g)) {
    let i = skipTrivia(text, match.index + match[0].length);
    if (text[i] === '(') {
      const close = text.indexOf(')', i + 1);
      if (close === -1) continue;
      i = skipTrivia(text, close + 1);
    }
    if (text[i] !== '{') continue;
    i = skipTrivia(text, i + 1);
    if (text[i] === '}') {
      matches.push({ start: match.index, end: i + 1 });
    }
  }
  return matches;
}

function lineCol(text, offset) {
  const before = text.slice(0, offset);
  const line = before.split('\n').length;
  const lineStart = before.lastIndexOf('\n') + 1;
  return { line, col: offset - lineStart + 1 };
}

function* walkFiles(dir) {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      yield* walkFiles(full);
    } else {
      yield full;
    }
  }
}

const ROOT = resolveRootArg();
const violations = [];

for (const file of walkFiles(ROOT)) {
  const rel = path.relative(ROOT, file).split(path.sep).join('/');
  if (SELF.test(rel)) continue;
  const scanned =
    isWorkflowFile(rel) ||
    isShellFile(rel) ||
    isPackageJson(rel) ||
    isHtmlFile(rel);
  if (!scanned) continue;
  const text = readFileSync(file, 'utf8');
  if (text === '') continue;
  const haystack = isWorkflowFile(rel) ? maskGithubExpressions(text) : text;
  for (const rule of TEXT_RULES) {
    if (!rule.appliesTo(rel)) continue;
    for (const match of haystack.matchAll(rule.pattern)) {
      const { line, col } = lineCol(text, match.index);
      violations.push(
        `${rel}:${line}:${col} ${rule.messageId}: ${rule.message} (${JSON.stringify(match[0].trim())})`,
      );
    }
  }
  if (isHtmlFile(rel)) {
    for (const span of scanEmptyInlineCatch(text)) {
      const { line, col } = lineCol(text, span.start);
      violations.push(
        `${rel}:${line}:${col} emptyInlineCatch: empty inline catch block swallows the failure silently`,
      );
    }
  }
}

if (violations.length > 0) {
  log.error('Failure-masking patterns found:');
  for (const v of violations) log.error(`  ${v}`);
  log.error(
    'Handle the failure explicitly - log it, rethrow, consume the outcome, or fail loudly.',
  );
  process.exit(1);
}

log.info('check-failure-masking: clean');
