import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { gateConfig } from './gate-config.mjs';
import { createLogger } from './logger.mjs';
import { resolveRootArg } from './repo-root.mjs';
import { walk } from './walk.mjs';

// Shared scaffolding for the scripts/check-*.mjs gates: scan roots, skip
// segments, TS script-kind detection, and the count-baseline ratchet.
// Consumers declare layout via standards.config.json -> gateConfig:
//   scanDirs:      top-level dirs to scan (default monorepo layout)
//   skipSegments:  extra path segments to skip, merged over the defaults

const log = createLogger('check-gate-lib');
export const ROOT = resolveRootArg();
const config = gateConfig();
const SCAN_DIRS = Array.isArray(config.scanDirs)
  ? config.scanDirs.filter((d) => typeof d === 'string')
  : ['apps', 'packages', 'scripts', 'orchestrators'];
export const SOURCE_EXT = /\.(?:[cm]?[jt]sx?)$/;

const DEFAULT_SKIP_SEGMENTS = [
  'node_modules',
  'dist',
  'coverage',
  '.output',
  '.wxt',
  '.vercel',
  '.stryker-tmp',
  '.memlab',
  '.lighthouseci',
  'playwright-report',
  'test-results',
  'generated',
];
const SKIP_SEGMENTS = new Set([
  ...DEFAULT_SKIP_SEGMENTS,
  ...(Array.isArray(config.skipSegments) ? config.skipSegments : []),
]);

export function toRelPath(root, file) {
  return path.relative(root, file).split(path.sep).join('/');
}

export function hasSkippedSegment(rel) {
  return rel.split('/').some((seg) => SKIP_SEGMENTS.has(seg));
}

export function* sourceFiles(root = ROOT) {
  for (const dir of SCAN_DIRS) {
    const abs = path.join(root, dir);
    if (!existsSync(abs)) continue;
    yield* walk(abs, (f) => SOURCE_EXT.test(f));
  }
}

// Yields { rel, file } for every scanned source file that `isExempt` does
// not reject - the shared scan-loop skeleton for the check-* gates.
export function* scanEntries(root, isExempt = () => false) {
  for (const file of sourceFiles(root)) {
    const rel = toRelPath(root, file);
    if (isExempt(rel)) continue;
    yield { rel, file };
  }
}

export function tsSourceFile(rel, text) {
  return ts.createSourceFile(
    rel,
    text,
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(rel),
  );
}

function scriptKindFor(file) {
  if (file.endsWith('.tsx') || file.endsWith('.jsx')) return ts.ScriptKind.TSX;
  if (file.endsWith('.ts')) return ts.ScriptKind.TS;
  return ts.ScriptKind.JS;
}

function validBaselineEntry(rel, count) {
  return rel !== '' && Number.isInteger(count) && count >= 0;
}

function parseBaselineEntry(raw) {
  const line = raw.trim();
  if (!line || line.startsWith('#')) return null;
  const eq = line.lastIndexOf('=');
  if (eq === -1) return null;
  const rel = line.slice(0, eq).trim().replaceAll('\\', '/');
  const count = Number.parseInt(line.slice(eq + 1).trim(), 10);
  if (!validBaselineEntry(rel, count)) return null;
  return [rel, count];
}

function parseBaseline(root, baselinePath) {
  const file = path.join(root, baselinePath);
  const baseline = new Map();
  if (!existsSync(file)) return baseline;
  for (const raw of readFileSync(file, 'utf8').split('\n')) {
    const entry = parseBaselineEntry(raw);
    if (entry) baseline.set(entry[0], entry[1]);
  }
  return baseline;
}

const byRel = (a, b) => a[0].localeCompare(b[0]);

function compareCounts(actual, baseline) {
  const failures = [];
  const shrinkNotes = [];
  for (const [rel, count] of [...actual.entries()].toSorted(byRel)) {
    const allowed = baseline.get(rel) ?? 0;
    if (count > allowed) {
      failures.push({ rel, count, allowed });
    } else if (count < allowed) {
      shrinkNotes.push({ rel, count, allowed });
    }
  }
  return { failures, shrinkNotes };
}

// Baseline entries whose file no longer offends at all are stale too.
function staleEntries(actual, baseline) {
  const notes = [];
  for (const [rel, allowed] of [...baseline.entries()].toSorted(byRel)) {
    if (allowed > 0 && !actual.has(rel)) {
      notes.push({ rel, count: 0, allowed });
    }
  }
  return notes;
}

// Ratchet comparison shared by the count-baseline gates: counts above the
// baseline fail, counts below it (or files that dropped out entirely) are
// shrink notes. Both lists come back sorted by path for deterministic
// output.
function diffBaseline(actual, baseline) {
  const { failures, shrinkNotes } = compareCounts(actual, baseline);
  shrinkNotes.push(...staleEntries(actual, baseline));
  return { failures, shrinkNotes };
}

export function loadBaselineDiff(root, baselinePath, actual) {
  return diffBaseline(actual, parseBaseline(root, baselinePath));
}

export function printCountRows(rows, logger = null) {
  const target = logger || log;
  for (const { rel, count, allowed } of rows) {
    target.error(`  ${rel} count=${count} (baseline ${allowed})`);
  }
}

function printShrinkNotes(shrinkNotes, logger = null) {
  if (shrinkNotes.length === 0) return;
  const target = logger || log;
  target.error('shrink the baseline - counts dropped below it:');
  printCountRows(shrinkNotes, logger);
}

// Shared epilogue for the ratchet gates: shrink notes, exit 1 on failures,
// otherwise print the gate's clean summary.
export function finishRatchetGate({
  failures,
  shrinkNotes,
  cleanMessage,
  logger = null,
}) {
  printShrinkNotes(shrinkNotes, logger);
  if (failures.length > 0) process.exit(1);
  const target = logger || log;
  target.info(cleanMessage);
}
