import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  finishRatchetGate,
  hasSkippedSegment,
  loadBaselineDiff,
  ROOT,
  SOURCE_EXT,
  scanEntries,
  toRelPath,
} from './check-gate-lib.mjs';
import { createLogger } from './logger.mjs';

const log = createLogger('check-ascii');

// Gate: source files must use common characters - printable ASCII for
// punctuation and symbols. Non-ASCII *letters* stay allowed because pt-BR
// locale strings legitimately need accents, but typographic dashes, dots,
// curly quotes, emoji, and other symbols must be written as ASCII
// equivalents so diffs, greps, and reviews stay unambiguous across tools
// and fonts.
//
// Allowed: 0x20-0x7E plus tab/LF/CR, and any non-ASCII Unicode letter,
// number, or combining mark. Everything else is a violation.
//
// Counts violating CHARACTERS per file and compares against a committed
// baseline with ratchet semantics: above baseline fails, below baseline
// asks to shrink the baseline.
//
// Baseline format (scripts/ascii-baseline.txt):
//   relpath=count   one per line, `#` comments allowed.

const BASELINE_PATH = path.join('scripts', 'ascii-baseline.txt');
const MAX_REPORTED_SPOTS = 10;

// This checker and its spec necessarily contain the pattern strings.
const SELF = new Set([
  'scripts/check-ascii.mjs',
  'scripts/check-ascii.spec.mjs',
]);

// Unicode letters, numbers, and combining marks are allowed outside ASCII
// (accents, CJK ideographs, etc.); every other non-ASCII code point is not.
const LETTERISH = /[\p{L}\p{N}\p{M}]/u;

function isViolation(ch) {
  const cp = ch.codePointAt(0);
  if (cp < 0x20) return cp !== 0x09 && cp !== 0x0a && cp !== 0x0d;
  if (cp <= 0x7e) return false;
  return !LETTERISH.test(ch);
}

function collectViolations(text) {
  const violations = [];
  let line = 1;
  let lineStart = 0;
  let offset = 0;
  for (const ch of text) {
    if (ch === '\n') {
      line += 1;
      lineStart = offset + 1;
    }
    if (isViolation(ch)) {
      violations.push({
        line,
        col: offset - lineStart + 1,
        char: ch,
        cp: ch.codePointAt(0).toString(16).toUpperCase(),
      });
    }
    offset += ch.length;
  }
  return violations;
}

function isExempt(rel) {
  if (SELF.has(rel)) return true;
  if (rel.endsWith('.d.ts')) return true;
  return hasSkippedSegment(rel);
}

const actual = new Map();
const spots = new Map();

function scanFile(file) {
  const rel = toRelPath(ROOT, file);
  if (isExempt(rel)) return;
  const violations = collectViolations(readFileSync(file, 'utf8'));
  if (violations.length === 0) return;
  actual.set(rel, violations.length);
  spots.set(rel, violations);
}

for (const { file } of scanEntries(ROOT, isExempt)) {
  scanFile(file);
}
// Root-level config/tooling files (eslint.config.ts, vite configs, ...) sit
// outside SCAN_DIRS but are held to the same rule.
for (const entry of readdirSync(ROOT, { withFileTypes: true })) {
  if (!entry.isFile() || !SOURCE_EXT.test(entry.name)) continue;
  scanFile(path.join(ROOT, entry.name));
}

const { failures, shrinkNotes } = loadBaselineDiff(ROOT, BASELINE_PATH, actual);

if (failures.length > 0) {
  log.error('Non-ASCII punctuation/symbols above the baseline found:');
  for (const { rel, count, allowed } of failures) {
    log.error(`  ${rel} count=${count} (baseline ${allowed})`);
    for (const spot of (spots.get(rel) ?? []).slice(0, MAX_REPORTED_SPOTS)) {
      log.error(
        `    ${rel}:${spot.line}:${spot.col} U+${spot.cp} ${JSON.stringify(spot.char)}`,
      );
    }
  }
  log.error(
    'Replace typographic characters with ASCII equivalents - do not raise the baseline.',
  );
}

finishRatchetGate({
  failures,
  shrinkNotes,
  cleanMessage: `check-ascii: clean (${actual.size} file(s) at/under baseline)`,
  logger: log,
});
