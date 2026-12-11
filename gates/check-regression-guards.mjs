import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  finishRatchetGate,
  hasSkippedSegment,
  loadBaselineDiff,
  ROOT,
  scanEntries,
} from './check-gate-lib.mjs';
import { createLogger } from './logger.mjs';

const log = createLogger('check-regression-guards');

// Gate: every spec file (*.spec.* / *.test.*) must declare the regression
// it guards as a first-line comment - `// @regression-guard: <behavior>`
// or `// @regression-guard: none - <reason>` - so a reviewer can tell a
// real regression guard from test theater without reading the whole file.
//
// Files that legitimately cannot comply yet are grandfathered in a
// committed baseline with ratchet semantics: an entry may only be removed
// (by adding the annotation), never added or kept for a file that gained
// the annotation.
//
// Baseline format (scripts/regression-guards-baseline.txt):
//   relpath=1   one per line, `#` comments allowed.

const BASELINE_PATH = path.join('scripts', 'regression-guards-baseline.txt');
const SPEC_NAME = /\.(?:spec|test)\.[cm]?[jt]sx?$/;
const ANNOTATION = /@regression-guard:/;
const COMMENT_LINE = /^\s*(?:\/\/|\/\*)/;

// This checker and its spec are spec files themselves.
const SELF = new Set([
  'scripts/check-regression-guards.mjs',
  'scripts/check-regression-guards.spec.mjs',
]);

// Files vendored from dev-standards are upstream bytes - consumers cannot
// add the annotation locally, so the lockfile exempts them.
function vendoredFiles() {
  try {
    const lock = JSON.parse(
      readFileSync(path.join(ROOT, '.standards-sync.json'), 'utf8'),
    );
    if (lock?.files && typeof lock.files === 'object') {
      return new Set(Object.keys(lock.files));
    }
  } catch {
    // No lockfile - nothing is vendored.
  }
  return new Set();
}

const VENDORED = vendoredFiles();

function isExempt(rel) {
  if (SELF.has(rel)) return true;
  if (VENDORED.has(rel)) return true;
  if (hasSkippedSegment(rel)) return true;
  return !SPEC_NAME.test(path.posix.basename(rel));
}

function missingAnnotation(file) {
  const firstLine = readFileSync(file, 'utf8').split('\n', 1)[0] ?? '';
  return !(COMMENT_LINE.test(firstLine) && ANNOTATION.test(firstLine));
}

const actual = new Map();
for (const { rel, file } of scanEntries(ROOT, isExempt)) {
  if (missingAnnotation(file)) actual.set(rel, 1);
}

const { failures, shrinkNotes } = loadBaselineDiff(ROOT, BASELINE_PATH, actual);

if (failures.length > 0) {
  log.error('Spec files missing a first-line @regression-guard found:');
  for (const { rel } of failures) {
    log.error(
      `  ${rel} - add "// @regression-guard: <behavior>" (or "none - <reason>") as line 1`,
    );
  }
  log.error(
    'Annotate the spec or add it to scripts/regression-guards-baseline.txt - do not grow the baseline for new files.',
  );
}

finishRatchetGate({
  failures,
  shrinkNotes,
  cleanMessage: `check-regression-guards: clean (${actual.size} file(s) at/under baseline)`,
  logger: log,
});
