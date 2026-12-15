// Coverage artifact -> per-file coverage summaries for
// check-diff-coverage.mjs. Two producers, one normalized shape
// Map<repoRel, { lines: {covered,total}, branches: {covered,total}|null }>:
//
//   - jest coverage-final.json (istanbul): statementMap + per-statement
//     hit counts for lines, branchMap + per-branch-path counts for
//     branches, one file per workspace under apps/*/coverage and
//     packages/*/coverage.
//   - node --test NODE_V8_COVERAGE JSON (scripts/*.mjs run by
//     run-scripts-coverage.mjs, including gate scripts spawned via
//     spawnSync): V8 block-coverage ranges converted to line hits.
//     V8 has no branch data, so script/orchestrator summaries carry
//     branches: null and the gate compares lines only.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gateConfig } from './gate-config.mjs';

function emptyHits() {
  return { exec: new Set(), covered: new Set() };
}

// hits is { exec: Set<line>, covered: Set<line> }; a line counts once no
// matter how many statements span it.
export function summarizeHits(hits) {
  return {
    lines: { covered: hits.covered.size, total: hits.exec.size },
    branches: null,
  };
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

// Each entry in branchMap.locations is one branch path; b[id] holds the
// per-path hit counts in the same order. A path counts as covered when
// its count is > 0.
function istanbulBranchCounts(entry) {
  const { b = {} } = entry;
  let covered = 0;
  let total = 0;
  for (const counts of Object.values(b)) {
    for (const count of counts) {
      total += 1;
      if (count > 0) covered += 1;
    }
  }
  return { covered, total };
}

function istanbulFileSummary(entry) {
  const summary = summarizeHits(istanbulFileHits(entry));
  summary.branches = istanbulBranchCounts(entry);
  return summary;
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

// Workspaces (top/<name>) that contain at least one wanted rel. Rels
// outside the configured tops contribute nothing.
function wantedWorkspaces(wanted, tops) {
  const workspaces = new Set();
  for (const rel of wanted) {
    const [top, name] = rel.split('/');
    if (tops.includes(top) && name) workspaces.add(`${top}/${name}`);
  }
  return workspaces;
}

function coverageJsonFiles(root, wanted = null) {
  const configured = gateConfig(root).diffCoverage?.coverageWorkspaceDirs;
  const tops = Array.isArray(configured) ? configured : ['apps', 'packages'];
  if (wanted !== null) {
    const workspaces = wantedWorkspaces(wanted, tops);
    if (workspaces.size === 0) return [];
    return [...workspaces]
      .map((ws) => path.join(root, ws, 'coverage', 'coverage-final.json'))
      .filter((file) => existsSync(file));
  }
  return tops.flatMap((top) => workspaceCoverageFiles(path.join(root, top)));
}

function mergeCoverageJson(hits, root, file, wanted) {
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  for (const [abs, entry] of Object.entries(raw.files ?? raw)) {
    const rel = path.relative(root, abs).split(path.sep).join('/');
    if (wanted !== null && !wanted.has(rel)) continue;
    hits.set(rel, istanbulFileSummary(entry));
  }
}

// Jest emits coverage-final.json per workspace; keys are absolute paths.
// `wanted` (Set of repo-rel paths) scopes both which workspace artifacts
// are opened and which entries are summarized - callers checking a small
// diff never pay to parse unrelated workspaces.
export function istanbulSummaries(root, wanted = null) {
  const hits = new Map();
  for (const file of coverageJsonFiles(root, wanted)) {
    mergeCoverageJson(hits, root, file, wanted);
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

function v8EntriesOf(text) {
  const raw = JSON.parse(text);
  // Node writes either a bare array or { result: [...], timestamp }.
  return Array.isArray(raw) ? raw : (raw.result ?? []);
}

// `wanted` = { hrefs: Set<string>, abs: Set<string> }: the file text is
// scanned for a wanted file:// URL before JSON.parse runs, so artifacts
// that cannot contain wanted entries are never parsed. Parsed entries are
// then kept only for wanted absolute paths.
function mergeV8File(index, file, wanted) {
  const text = readFileSync(file, 'utf8');
  if (wanted !== null) {
    let hit = false;
    for (const href of wanted.hrefs) {
      if (text.includes(href)) {
        hit = true;
        break;
      }
    }
    if (!hit) return;
  }
  for (const entry of v8EntriesOf(text)) {
    if (!isFileUrl(entry)) continue;
    const abs = fileURLToPath(entry.url);
    if (wanted !== null && !wanted.abs.has(abs)) continue;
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

function v8JsonFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => name.endsWith('.json'));
}

// Merge every V8 coverage JSON in dir -> Map<absPath, ranges[][]> - one
// inner array per process that loaded the file.
export function v8CoverageIndex(dir, wanted = null) {
  const index = new Map();
  for (const name of v8JsonFiles(dir)) {
    mergeV8File(index, path.join(dir, name), wanted);
  }
  return index;
}

// Cheap structural check for the skip-cleanly contract: artifact files
// exist (no parsing). Producers always emit entries, so file presence is
// a faithful proxy for the old non-empty-map check.
export function coverageArtifactPresent(root) {
  if (coverageJsonFiles(root).length > 0) return true;
  const configured = gateConfig(root).diffCoverage?.v8Dir;
  const v8Dir = path.join(
    root,
    configured ?? path.join('coverage', 'v8-scripts'),
  );
  return v8JsonFiles(v8Dir).length > 0;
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

// V8 index -> Map<repoRel, summary> for files inside root. V8 has no
// branch data, so every summary carries branches: null. `wanted` (Set of
// repo-rel paths) limits the expensive per-line scan to changed files.
export function v8Summaries(root, index, wanted = null) {
  const summaries = new Map();
  for (const [abs, entries] of index) {
    const rel = path.relative(root, abs).split(path.sep).join('/');
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) continue;
    if (wanted !== null && !wanted.has(rel)) continue;
    if (!existsSync(abs)) continue;
    summaries.set(rel, summarizeHits(v8FileHits(abs, entries)));
  }
  return summaries;
}
