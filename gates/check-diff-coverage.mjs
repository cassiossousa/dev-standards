#!/usr/bin/env node
// Diff-coverage (patch coverage) gate - the line-level companion to
// check-new-code-tests.mjs. Every executable line this change adds or
// modifies in a coverable target must be executed by the test suite:
//
//   - apps/*/src + packages/* -> jest coverage-final.json artifacts
//   - scripts/* -> V8 coverage from run-scripts-coverage.mjs
//     (NODE_V8_COVERAGE; spec-spawned gate scripts are captured too)
//
// Changed lines = `git diff -U0 <merge-base>` against the working tree
// (committed + uncommitted in one pass) plus untracked files. Targets
// reuse isTargetFile, so type-only modules, barrels, specs, and exempt
// surfaces never reach this gate. A changed target with no coverage
// artifact entry is a violation. Missing artifacts -> skip + exit 0.
//
//   node scripts/check-diff-coverage.mjs [--min-patch-coverage 100]
import { existsSync } from 'node:fs';
import path from 'node:path';
import {
  istanbulCoverage,
  v8CoverageIndex,
  v8FileHits,
} from './diff-coverage-data.mjs';
import { changedLineMap, parseDiffLines } from './diff-coverage-diff.mjs';
import { gateConfig } from './gate-config.mjs';
import { createLogger } from './logger.mjs';
import {
  allowlistEntryAppliesTo,
  allowlistMatches,
  parseAllowlist,
} from './new-code/allowlist.mjs';
import { resolveBase } from './new-code/check-new-code-tests.mjs';
import { isTargetFile } from './new-code/targets.mjs';
import { resolveRootArg } from './repo-root.mjs';
import { argValue, invokedAsScript } from './script-cli.mjs';

const log = createLogger('check-diff-coverage');

export { changedLineMap, parseDiffLines };

function hitsFor(rel, root, istanbul, v8Index) {
  const istanbulHits = istanbul.get(rel);
  if (istanbulHits) return istanbulHits;
  if (!rel.startsWith('scripts/') && !rel.startsWith('orchestrators/')) {
    return null;
  }
  const abs = path.join(root, rel);
  const ranges = v8Index.get(abs);
  if (!ranges || !existsSync(abs)) return null;
  return v8FileHits(abs, ranges);
}

function targetLineStats(lines, hits) {
  const execLines = [...lines].filter((n) => hits.exec.has(n));
  const misses = execLines.filter((n) => !hits.covered.has(n));
  return { execCount: execLines.length, missCount: misses.length, misses };
}

export function evaluate(ctx) {
  const { changed, root, istanbul, v8Index } = ctx;
  let covered = 0;
  let total = 0;
  const uncovered = new Map();
  const noData = [];
  const sorted = [...changed.entries()].toSorted(([a], [b]) =>
    a.localeCompare(b),
  );
  for (const [rel, lines] of sorted) {
    if (!isTargetFile(rel, root)) continue;
    const hits = hitsFor(rel, root, istanbul, v8Index);
    if (hits === null) {
      noData.push(rel);
      continue;
    }
    const stats = targetLineStats(lines, hits);
    covered += stats.execCount - stats.missCount;
    total += stats.execCount;
    if (stats.missCount > 0) uncovered.set(rel, stats.misses);
  }
  return { covered, total, uncovered, noData };
}

function formatUncovered(uncovered, noData) {
  const lines = [];
  for (const [rel, misses] of uncovered) {
    const shown = misses.slice(0, 20).join(', ');
    const more = misses.length > 20 ? ` (+${misses.length - 20} more)` : '';
    lines.push(`  uncovered ${rel}:${shown}${more}`);
  }
  for (const rel of noData) {
    lines.push(`  no coverage data ${rel} - changed code nothing executes`);
  }
  return lines;
}

function patchPct(covered, total) {
  return total === 0 ? 100 : (100 * covered) / total;
}

function report(result, minPct) {
  const { covered, total, uncovered, noData } = result;
  if (total === 0 && noData.length === 0) {
    log.info('Diff coverage: no executable changed lines in targets.');
    return 0;
  }
  const pct = patchPct(covered, total);
  log.info(
    `Diff coverage: ${covered}/${total} changed executable lines covered ` +
      `(${pct.toFixed(1)}%, floor ${minPct}%)`,
  );
  for (const line of formatUncovered(uncovered, noData)) {
    log.warn(line);
  }
  if (pct < minPct || noData.length > 0) {
    log.error(
      `FAIL: patch coverage ${pct.toFixed(1)}% below floor ${minPct}% ` +
        'or changed targets lack coverage data. Cover the changed lines.',
    );
    return 1;
  }
  return 0;
}

// `.regression-gate-allowlist.json` excuses changed targets that no coverage
// artifact can ever contain (SPA entry points, Jest harness files). It only
// filters the noData list - uncovered executable lines still fail.
export function allowlistedNoData(noData, entries) {
  return noData.filter((rel) =>
    entries.some(
      (entry) =>
        allowlistEntryAppliesTo(entry, 'diff-coverage') &&
        allowlistMatches(rel, entry.path),
    ),
  );
}

function collectArtifacts(root) {
  return {
    istanbul: istanbulCoverage(root),
    v8Index: v8CoverageIndex(
      path.join(
        root,
        gateConfig().diffCoverage?.v8Dir ?? path.join('coverage', 'v8-scripts'),
      ),
    ),
  };
}

function hasAnyArtifact({ istanbul, v8Index }) {
  return istanbul.size > 0 || v8Index.size > 0;
}

function readAllowlist(root) {
  const { entries, errors } = parseAllowlist(root);
  if (errors.length === 0) return entries;
  for (const error of errors) log.error(error);
  return null;
}

function logAllowedNoData(noData, entries) {
  const allowed = new Set(allowlistedNoData(noData, entries));
  for (const rel of allowed) log.info(`  allowlisted no-data ${rel}`);
  return allowed;
}

function reportChangedCoverage(root, base, artifacts, minPct) {
  const changed = changedLineMap(root, base);
  const entries = readAllowlist(root);
  if (entries === null) return 1;
  const result = evaluate({ changed, root, ...artifacts });
  const allowed = logAllowedNoData(result.noData, entries);
  return report(
    { ...result, noData: result.noData.filter((rel) => !allowed.has(rel)) },
    minPct,
  );
}

export function run(root, { baseRef = null, minPct = 100 } = {}) {
  const base = resolveBase(root, baseRef);
  if (!base) {
    log.info('check-diff-coverage: no base ref - skipping.');
    return 0;
  }
  const artifacts = collectArtifacts(root);
  if (!hasAnyArtifact(artifacts)) {
    log.info(
      'check-diff-coverage: no coverage artifacts - run the coverage ' +
        'suites first. Skipping.',
    );
    return 0;
  }
  return reportChangedCoverage(root, base, artifacts, minPct);
}

if (invokedAsScript(import.meta.url)) {
  const minArg = argValue('--min-patch-coverage');
  process.exitCode = run(resolveRootArg(), {
    baseRef: argValue('--base'),
    minPct: minArg === null ? 100 : Number(minArg),
  });
}
