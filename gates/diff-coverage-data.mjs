// Coverage artifact -> per-file executable-line hit data for
// check-diff-coverage.mjs. Two producers, one normalized shape
// Map<repoRel, { exec: Set<line>, covered: Set<line> }> where a line is
// "executable" when a statement/range covers it and "covered" when that
// statement/range ran at least once.
//
//   - jest coverage-final.json (istanbul): statementMap + per-statement
//     hit counts, one file per workspace under apps/*/coverage and
//     packages/*/coverage.
//   - node --test NODE_V8_COVERAGE JSON (scripts/*.mjs run by
//     run-scripts-coverage.mjs, including gate scripts spawned via
//     spawnSync): V8 block-coverage ranges converted to line hits.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gateConfig } from './gate-config.mjs';

function emptyHits() {
  return { exec: new Set(), covered: new Set() };
}

function locLine(node) {
  return node && typeof node.line === 'number' ? node.line : null;
}

function statementLineSpan(loc) {
  if (!loc?.start || !loc.end) return null;
  const start = locLine(loc.start);
  const end = locLine(loc.end);
  if (start === null || end === null) return null;
  return { start, end };
}

function addStatementLines(hits, span, ran) {
  for (let line = span.start; line <= span.end; line += 1) {
    hits.exec.add(line);
    if (ran) hits.covered.add(line);
  }
}

function istanbulFileHits(entry) {
  const hits = emptyHits();
  const { statementMap = {}, s = {} } = entry;
  for (const [id, loc] of Object.entries(statementMap)) {
    const span = statementLineSpan(loc);
    if (span !== null) {
      addStatementLines(hits, span, (s[id] ?? 0) > 0);
    }
  }
  return hits;
}

function workspaceCoverageFiles(topDir) {
  if (!existsSync(topDir)) return [];
  return readdirSync(topDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) =>
      path.join(topDir, entry.name, 'coverage', 'coverage-final.json'),
    )
    .filter((file) => existsSync(file));
}

function coverageJsonFiles(root) {
  const configured = gateConfig().diffCoverage?.coverageWorkspaceDirs;
  const tops = Array.isArray(configured) ? configured : ['apps', 'packages'];
  return tops.flatMap((top) => workspaceCoverageFiles(path.join(root, top)));
}

function mergeIstanbulFile(hits, root, abs, entry) {
  const rel = path.relative(root, abs).split(path.sep).join('/');
  hits.set(rel, istanbulFileHits(entry));
}

function mergeCoverageJson(hits, root, file) {
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  for (const [abs, entry] of Object.entries(raw.files ?? raw)) {
    mergeIstanbulFile(hits, root, abs, entry);
  }
}

// Jest emits coverage-final.json per workspace; keys are absolute paths.
export function istanbulCoverage(root) {
  const hits = new Map();
  for (const file of coverageJsonFiles(root)) {
    mergeCoverageJson(hits, root, file);
  }
  return hits;
}

function entryRanges(entry) {
  return (entry.functions ?? []).flatMap((fn) =>
    (fn.ranges ?? []).map((r) => ({
      start: r.startOffset,
      end: r.endOffset,
      count: r.count ?? 0,
    })),
  );
}

function isFileUrl(entry) {
  return typeof entry.url === 'string' && entry.url.startsWith('file://');
}

function v8EntriesOf(file) {
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  // Node writes either a bare array or { result: [...], timestamp }.
  return Array.isArray(raw) ? raw : (raw.result ?? []);
}

function mergeV8File(index, file) {
  for (const entry of v8EntriesOf(file)) {
    if (!isFileUrl(entry)) continue;
    const abs = fileURLToPath(entry.url);
    const ranges = entryRanges(entry);
    if (ranges.length === 0) continue;
    // Entries stay per-process: V8 emits different block granularity per
    // process (an import-only process emits the full fine-grained tree at
    // count 0, a running process coarser ranges at count >0). Merging by
    // span would let the zero-count fine ranges shadow real hits.
    const list = index.get(abs) ?? [];
    list.push(ranges);
    index.set(abs, list);
  }
}

// Merge every V8 coverage JSON in dir -> Map<absPath, ranges[][]> - one
// inner array per process that loaded the file.
export function v8CoverageIndex(dir) {
  const index = new Map();
  if (!existsSync(dir)) return index;
  for (const name of readdirSync(dir)) {
    if (name.endsWith('.json')) {
      mergeV8File(index, path.join(dir, name));
    }
  }
  return index;
}

function lineStartOffsets(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\n') starts.push(i + 1);
  }
  return starts;
}

function isSkippableLine(content) {
  return !content || content.startsWith('//') || content.startsWith('*');
}

function lineSpan(starts, text, line) {
  const spanStart = starts[line];
  const spanEnd = line + 1 < starts.length ? starts[line + 1] : text.length;
  return { spanStart, spanEnd };
}

function overlappingRanges(ranges, spanStart, spanEnd) {
  return ranges.filter((r) => r.start < spanEnd && r.end > spanStart);
}

function lineFirstToken(text, spanStart, spanEnd) {
  const offset = text.slice(spanStart, spanEnd).search(/\S/);
  return offset === -1 ? null : spanStart + offset;
}

// Innermost V8 range containing a point, smallest first. A line is
// covered when the block its first token sits in ran - matching istanbul
// line semantics. Taking the smallest range overlapping the whole line
// would let an untaken same-line branch (`if (x) return;`) mask the
// executed statement around it.
function innermostAt(ranges, pos) {
  const containing = ranges.filter((r) => r.start <= pos && pos < r.end);
  if (containing.length === 0) return null;
  return containing.reduce((a, b) =>
    b.end - b.start < a.end - a.start ? b : a,
  );
}

// V8 offsets are UTF-16 code units; the repo's ASCII gate keeps them
// aligned with JS string indices for the files this gate measures. Line
// hits are approximate: a line is covered when the block its first token
// sits in ran in ANY process entry - V8's own range merging is count
// aware, so per-entry innermost selection stays honest. Blank/comment
// lines are skipped explicitly.
export function v8FileHits(absPath, entries) {
  const hits = emptyHits();
  const text = readFileSync(absPath, 'utf8');
  const starts = lineStartOffsets(text);
  for (const ranges of entries) {
    mergeEntryHits(hits, text, starts, ranges);
  }
  return hits;
}

function rangeAtLine(innermostFirst, text, starts, line) {
  const { spanStart, spanEnd } = lineSpan(starts, text, line);
  const content = text.slice(spanStart, spanEnd).trim();
  if (isSkippableLine(content)) return null;
  const pos = lineFirstToken(text, spanStart, spanEnd);
  if (pos === null) return null;
  return (
    innermostAt(innermostFirst, pos) ??
    overlappingRanges(innermostFirst, spanStart, spanEnd)[0] ??
    null
  );
}

function mergeEntryHits(hits, text, starts, ranges) {
  const innermostFirst = ranges.toSorted(
    (a, b) => a.end - a.start - (b.end - b.start),
  );
  for (let line = 0; line < starts.length; line += 1) {
    const range = rangeAtLine(innermostFirst, text, starts, line);
    if (range === null) continue;
    hits.exec.add(line + 1);
    if (range.count > 0) hits.covered.add(line + 1);
  }
}
