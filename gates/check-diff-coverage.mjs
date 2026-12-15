#!/usr/bin/env node
// Diff-coverage gate - CI-only regression ratchet for measurable source.
// Replaces the retired same-diff test-mapping gate: instead of demanding a
// spec per change, it demands that coverage never goes DOWN.
//
//   - apps/*/src + packages/* -> jest coverage-final.json artifacts
//     (line AND branch summaries from istanbul statementMap/branchMap)
//   - scripts/* + orchestrators/* -> V8 coverage from
//     run-scripts-coverage.mjs (line summaries only; V8 has no branches)
//
// Changed set = `git diff --name-only <merge-base>...HEAD` plus uncommitted
// and untracked files (same plumbing the old gate used). Targets reuse
// isTargetFile, so type-only modules, barrels, specs, and exempt surfaces
// never reach this gate.
//
// Per changed target file:
//   - apps/packages file with no istanbul entry -> skipped: jest
//     collectCoverageFrom excludes it (entry points, test harnesses), so
//     there is nothing to measure. No per-file test is demanded.
//   - scripts/orchestrators file with no V8 entry -> violation: the file
//     exists but nothing executed it.
//   - in the committed baseline (.coverage-baseline.json) -> FAIL when
//     line% or branch% drops more than `epsilon` percentage points below
//     the baseline (default 0.5; gateConfig.diffCoverage.epsilon).
//   - NOT in the baseline (new file) -> FAIL when below the per-area floor
//     in gateConfig.diffCoverage.floors[<area>] (fallback 80/80; branch
//     floor skipped for line-only V8 files).
//
// Missing coverage artifacts or a missing baseline -> info + exit 0, same
// skip-cleanly contract as before: wire the gate only where the coverage
// steps run first (dependsOn).
//
//   node scripts/check-diff-coverage.mjs [--base REF] [--update-baseline]
//
// --update-baseline recomputes summaries for every target file present in
// the artifacts and rewrites the baseline file - the sanctioned valve for
// intentional coverage drift (spec refactors, moved lines). Deterministic:
// sorted keys, no timestamps.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  coverageArtifactPresent,
  istanbulSummaries,
  v8CoverageIndex,
  v8Summaries,
} from './diff-coverage-data.mjs';
import { gateConfig } from './gate-config.mjs';
import { createLogger } from './logger.mjs';
import { collectChangedFiles, resolveBase } from './new-code/changed-files.mjs';
import { isTargetFile } from './new-code/targets.mjs';
import { resolveRootArg } from './repo-root.mjs';
import { argValue, invokedAsScript } from './script-cli.mjs';

const log = createLogger('check-diff-coverage');

const DEFAULT_EPSILON = 0.5;
const DEFAULT_FLOOR = { lines: 80, branches: 80 };
const V8_DOMAINS = ['scripts/', 'orchestrators/'];

function pct({ covered, total }) {
  return total === 0 ? 100 : (100 * covered) / total;
}

function fmtPct(value) {
  return `${value.toFixed(1)}%`;
}

// 'apps/<app>/...' and 'packages/<pkg>/...' share the workspace prefix;
// scripts/ and orchestrators/ are their own areas.
function areaOf(rel) {
  const segments = rel.split('/');
  if (segments[0] === 'apps' || segments[0] === 'packages') {
    return segments.slice(0, 2).join('/');
  }
  return segments[0];
}

function floorFor(rel, floors) {
  return floors[areaOf(rel)] ?? floors[segments0(rel)] ?? DEFAULT_FLOOR;
}

function segments0(rel) {
  return rel.split('/')[0];
}

function isV8Domain(rel) {
  return V8_DOMAINS.some((prefix) => rel.startsWith(prefix));
}

function summaryFor(rel, istanbul, v8) {
  return isV8Domain(rel) ? v8.get(rel) : istanbul.get(rel);
}

function baselinePath(root) {
  const configured = gateConfig(root).diffCoverage?.baseline;
  return path.join(root, configured ?? '.coverage-baseline.json');
}

export function loadBaseline(root) {
  const file = baselinePath(root);
  if (!existsSync(file)) return null;
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    if (data?.version !== 1 || typeof data.files !== 'object') return null;
    return data.files;
  } catch {
    return null;
  }
}

function compareSummary(rel, summary, baseEntry, epsilon, floors) {
  if (!baseEntry) {
    const floor = floorFor(rel, floors);
    const misses = [];
    if (pct(summary.lines) < floor.lines) {
      misses.push(
        `lines ${fmtPct(pct(summary.lines))} < floor ${floor.lines}%`,
      );
    }
    if (
      summary.branches &&
      floor.branches !== undefined &&
      pct(summary.branches) < floor.branches
    ) {
      misses.push(
        `branches ${fmtPct(pct(summary.branches))} < floor ${floor.branches}%`,
      );
    }
    return misses.length === 0
      ? null
      : { rel, kind: 'floor', detail: misses.join(', ') };
  }
  const misses = [];
  const lineDrop = pct(baseEntry.lines) - pct(summary.lines);
  if (lineDrop > epsilon) {
    misses.push(
      `lines ${fmtPct(pct(summary.lines))} dropped from baseline ` +
        `${fmtPct(pct(baseEntry.lines))}`,
    );
  }
  if (summary.branches && baseEntry.branches) {
    const branchDrop = pct(baseEntry.branches) - pct(summary.branches);
    if (branchDrop > epsilon) {
      misses.push(
        `branches ${fmtPct(pct(summary.branches))} dropped from baseline ` +
          `${fmtPct(pct(baseEntry.branches))}`,
      );
    }
  }
  return misses.length === 0
    ? null
    : { rel, kind: 'regression', detail: misses.join(', ') };
}

// changed: sorted repo-relative target files. Returns
// { violations, checked, skipped } - skipped counts files excused by
// coverage-excluded status.
export function evaluate({ changed, root, istanbul, v8, baseline }) {
  const cfg = gateConfig(root).diffCoverage ?? {};
  const epsilon = cfg.epsilon ?? DEFAULT_EPSILON;
  const floors = cfg.floors ?? {};
  const violations = [];
  let checked = 0;
  let skipped = 0;
  for (const rel of changed) {
    if (!isTargetFile(rel, root)) continue;
    const summary = summaryFor(rel, istanbul, v8);
    if (!summary) {
      if (isV8Domain(rel)) {
        violations.push({
          rel,
          kind: 'no-data',
          detail: 'no coverage data - nothing executed this file',
        });
      } else {
        // Istanbul-domain file absent from coverage-final.json: jest
        // collectCoverageFrom excludes it, so there is nothing to
        // measure. Skipping is the coverage-excluded contract - no
        // per-file test is demanded.
        skipped += 1;
      }
      continue;
    }
    checked += 1;
    const violation = compareSummary(
      rel,
      summary,
      baseline?.[rel],
      epsilon,
      floors,
    );
    if (violation) violations.push(violation);
  }
  return { violations, checked, skipped };
}

function report(result, baselineRel) {
  const { violations, checked, skipped } = result;
  for (const v of violations) {
    log.warn(`  ${v.kind} ${v.rel}: ${v.detail}`);
  }
  log.info(
    `Diff coverage: ${checked} changed target(s) checked, ` +
      `${violations.length} violation(s), ${skipped} skipped ` +
      `vs ${baselineRel}.`,
  );
  if (violations.length > 0) {
    log.error(
      'FAIL: coverage regressed on changed targets, or a new target is ' +
        'below its floor. Cover the new/changed code, or run ' +
        'check-diff-coverage --update-baseline if the drop is intentional.',
    );
    return 1;
  }
  return 0;
}

// Deterministic baseline document: sorted file keys, fixed field order.
export function buildBaseline(root, istanbul, v8) {
  const files = {};
  // Istanbul wins on overlap: jest workspaces are the branch-coverage
  // domain, V8 only fills scripts//orchestrators.
  const all = new Map([...v8, ...istanbul]);
  for (const rel of [...all.keys()].toSorted()) {
    if (!isTargetFile(rel, root)) continue;
    const summary = all.get(rel);
    const entry = {
      lines: {
        covered: summary.lines.covered,
        total: summary.lines.total,
      },
    };
    if (summary.branches) {
      entry.branches = {
        covered: summary.branches.covered,
        total: summary.branches.total,
      };
    }
    files[rel] = entry;
  }
  return { version: 1, files };
}

function updateBaseline(root, istanbul, v8) {
  const baseline = buildBaseline(root, istanbul, v8);
  const file = baselinePath(root);
  writeFileSync(file, `${JSON.stringify(baseline, null, 2)}\n`);
  log.info(
    `check-diff-coverage: wrote ${Object.keys(baseline.files).length} ` +
      `file(s) to ${path.relative(root, file) || file}.`,
  );
  return 0;
}

function v8DirFor(root) {
  return path.join(
    root,
    gateConfig(root).diffCoverage?.v8Dir ?? path.join('coverage', 'v8-scripts'),
  );
}

// V8 wanted-scope for the changed set: hrefs drive the pre-parse text
// filter, abs filters parsed entries. Empty when no scripts/orchestrators
// targets changed - the index is then skipped entirely.
function v8Scope(root, changed) {
  const rels = changed.filter(isV8Domain);
  if (rels.length === 0) return null;
  const abs = new Set();
  const hrefs = new Set();
  for (const rel of rels) {
    const file = path.join(root, ...rel.split('/'));
    abs.add(file);
    hrefs.add(pathToFileURL(file).href);
  }
  return { hrefs, abs };
}

// `wanted` = Set of changed target rel paths scopes artifact parsing to
// just those files; null parses everything (--update-baseline).
function collectArtifacts(root, wanted = null) {
  const scope = wanted === null ? null : v8Scope(root, [...wanted]);
  const v8Index =
    wanted !== null && scope === null
      ? new Map()
      : v8CoverageIndex(v8DirFor(root), scope);
  return {
    istanbul: istanbulSummaries(root, wanted),
    v8: v8Summaries(root, v8Index, wanted),
    hasV8: v8Index.size > 0,
  };
}

function hasAnyArtifact({ istanbul, hasV8 }) {
  return istanbul.size > 0 || hasV8;
}

export function run(root, { baseRef = null, update = false } = {}) {
  if (update) {
    const artifacts = collectArtifacts(root);
    if (!hasAnyArtifact(artifacts)) {
      log.info(
        'check-diff-coverage: no coverage artifacts - run the coverage ' +
          'suites first. Skipping.',
      );
      return 0;
    }
    return updateBaseline(root, artifacts.istanbul, artifacts.v8);
  }
  const base = resolveBase(root, baseRef);
  if (!base) {
    log.info('check-diff-coverage: no base ref - skipping.');
    return 0;
  }
  const changed = collectChangedFiles(root, base).filter((rel) =>
    isTargetFile(rel, root),
  );
  if (changed.length === 0) {
    log.info('check-diff-coverage: no changed target files.');
    return 0;
  }
  const baseline = loadBaseline(root);
  if (baseline === null) {
    log.info(
      'check-diff-coverage: no baseline file - skipping. Run with ' +
        '--update-baseline to create one.',
    );
    return 0;
  }
  if (!coverageArtifactPresent(root)) {
    log.info(
      'check-diff-coverage: no coverage artifacts - run the coverage ' +
        'suites first. Skipping.',
    );
    return 0;
  }
  const artifacts = collectArtifacts(root, new Set(changed));
  log.info(
    `check-diff-coverage: scoped artifacts for ${changed.length} ` +
      `changed target(s) - ${artifacts.istanbul.size} istanbul file(s), ` +
      `${artifacts.v8.size} v8 file(s).`,
  );
  const baselineRel = path.relative(root, baselinePath(root));
  const result = evaluate({
    changed,
    root,
    istanbul: artifacts.istanbul,
    v8: artifacts.v8,
    baseline,
  });
  return report(result, baselineRel);
}

if (invokedAsScript(import.meta.url)) {
  process.exitCode = run(resolveRootArg(), {
    baseRef: argValue('--base'),
    update: process.argv.includes('--update-baseline'),
  });
}
