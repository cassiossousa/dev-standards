import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import {
  finishRatchetGate,
  hasSkippedSegment,
  loadBaselineDiff,
  printCountRows,
  ROOT,
  scanEntries,
  tsSourceFile,
} from './check-gate-lib.mjs';
import { gateConfig } from './gate-config.mjs';
import { createLogger } from './logger.mjs';

// Gate: giant module-level array/object literals are data that wants to
// live in a data file, a generated artifact, or a typed fixture - not
// inline in a module where it inflates review diffs and bypasses the
// snapshot/content gates. Counts OFFENDING LITERALS per file (module-level
// `const X = [...]` / `const X = {...}` only - function-local and nested
// literals are exempt) and compares against a committed baseline with
// ratchet semantics: above baseline fails, below baseline asks to shrink
// the baseline.
//
// Baseline format (scripts/data-literals-baseline.txt):
//   relpath=count   one per line, `#` comments allowed.

const log = createLogger('check-data-literals');
const MAX_ELEMENTS = 15;
const BASELINE_PATH = path.join('scripts', 'data-literals-baseline.txt');

// Exempt path fragments - dictionaries, committed data snapshots, API
// contracts, MSW mocks, generated artifacts, and the shared testkit are
// data-by-design surfaces.
const DEFAULT_EXEMPT_FRAGMENTS = [
  'i18n/locales',
  '/data/',
  '/contract/',
  'mocks',
  'generated',
  'testkit',
];
const EXEMPT_FRAGMENTS = [
  ...DEFAULT_EXEMPT_FRAGMENTS,
  ...(Array.isArray(gateConfig().dataLiterals?.exemptFragments)
    ? gateConfig().dataLiterals.exemptFragments
    : []),
];

// This checker and its spec necessarily contain the pattern strings.
const SELF = new Set([
  'scripts/check-data-literals.mjs',
  'scripts/check-data-literals.spec.mjs',
]);

function isExempt(rel) {
  if (SELF.has(rel)) return true;
  if (rel.endsWith('.d.ts') || /\.spec\.[cm]?[jt]sx?$/.test(rel)) return true;
  if (hasSkippedSegment(rel)) return true;
  return EXEMPT_FRAGMENTS.some((frag) => rel.includes(frag));
}

function unwrapParens(node) {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function literalElementCount(node) {
  const init = unwrapParens(node);
  if (ts.isArrayLiteralExpression(init)) return init.elements.length;
  if (ts.isObjectLiteralExpression(init)) return init.properties.length;
  return 0;
}

function isModuleLiteralViolation(decl) {
  return (
    decl.initializer !== undefined &&
    literalElementCount(decl.initializer) > MAX_ELEMENTS
  );
}

// Only statements that sit directly on the SourceFile count as module-level;
// anything nested in a function/block is exempt by construction.
function countFileViolations(sourceFile) {
  let count = 0;
  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    count += statement.declarationList.declarations.filter(
      isModuleLiteralViolation,
    ).length;
  }
  return count;
}

const actual = new Map();
for (const { rel, file } of scanEntries(ROOT, isExempt)) {
  const sourceFile = tsSourceFile(rel, readFileSync(file, 'utf8'));
  const count = countFileViolations(sourceFile);
  if (count > 0) actual.set(rel, count);
}

const { failures, shrinkNotes } = loadBaselineDiff(ROOT, BASELINE_PATH, actual);

if (failures.length > 0) {
  log.error('Module-level literals over 15 elements above the baseline found:');
  printCountRows(failures);
  log.error(
    'Move the data to a data file/fixture or reduce it - do not raise the baseline.',
  );
}

finishRatchetGate({
  failures,
  shrinkNotes,
  cleanMessage: `check-data-literals: clean (${actual.size} file(s) at/under baseline)`,
  logger: log,
});
