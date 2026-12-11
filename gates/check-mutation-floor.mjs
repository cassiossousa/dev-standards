#!/usr/bin/env node
// Per-file mutation-score floor over a Stryker JSON report for an explicit
// target list - the assertive half of the mutation gate. Stryker's own
// thresholds only measure the aggregate score, so a file whose tests are
// pure render-existence theater can hide inside a green run; this gate
// fails each changed file whose own score sits below the floor.
//
// Input is the `json` reporter artifact (reports/mutation/mutation.json by
// default) plus the target files the caller already resolved (e.g. the
// diff gate's changed-and-mutated list). Targets with fewer than
// --min-mutants counted mutants are exempt: a two-mutant file cannot
// meaningfully score. Files absent from the report are skipped - Stryker
// generates no mutants for them.
//
// Score mirrors Stryker's own formula: (Killed + Timeout) / all non-ignored
// mutants. NoCoverage, RuntimeError, and CompileError all count against -
// an untested or broken mutant is still a survived mutant.
//
//   node scripts/check-mutation-floor.mjs \
//     --report <path-to-mutation.json> \
//     (--targets <csv> | --targets-file <path>) \
//     [--min-score 80] [--min-mutants 10]
//
// Missing or malformed report -> FAIL: the caller only invokes this after
// Stryker ran, so an absent artifact means the wiring is broken, not that
// there is nothing to check.
import { existsSync, readFileSync } from 'node:fs';
import { createLogger } from './logger.mjs';
import { argValue, invokedAsScript } from './script-cli.mjs';

const log = createLogger('check-mutation-floor');

const DEFAULT_MIN_SCORE = 80;
const DEFAULT_MIN_MUTANTS = 10;

const KILLED_STATUSES = new Set(['Killed', 'Timeout']);
const EXCLUDED_STATUSES = new Set(['Ignored']);

export function normalizePath(rel) {
  return rel.replace(/\\/g, '/').replace(/^\.\//, '');
}

// Stryker scores (Killed + Timeout) / (all mutants - Ignored). Pending and
// Skipped cannot appear in a finished report; if they ever do they count
// against the file rather than silently shrinking the denominator.
export function scoreMutants(mutants) {
  const counted = mutants.filter((m) => !EXCLUDED_STATUSES.has(m.status));
  const killed = counted.filter((m) => KILLED_STATUSES.has(m.status)).length;
  return {
    score: counted.length === 0 ? 100 : (100 * killed) / counted.length,
    killed,
    total: counted.length,
  };
}

function reportIndex(report) {
  const files = report?.files;
  if (typeof files !== 'object' || files === null) return new Map();
  const index = new Map();
  for (const key of Object.keys(files).toSorted()) {
    index.set(normalizePath(key), files[key]);
  }
  return index;
}

// Exact match first, then unique suffix match - Stryker keys may carry a
// project-root prefix the caller's workspace-relative targets lack.
function findFile(index, target) {
  const direct = index.get(target);
  if (direct !== undefined) return direct;
  const suffix = `/${target}`;
  const matches = [...index.keys()].filter((key) => key.endsWith(suffix));
  if (matches.length === 1) return index.get(matches[0]);
  if (matches.length > 1) {
    log.warn(
      `check-mutation-floor: ambiguous report match for ${target} ` +
        `(${matches.join(', ')}) - skipping.`,
    );
  }
  return undefined;
}

// Actionable detail for the mutants that hurt a file's score: surviving
// mutants mean tests let a bug through; NoCoverage mutants mean no test
// reaches the line at all. Both are listed on failure so the fix is
// obvious - assert the behavior or delete the dead branch.
function mutantDetail(mutant) {
  return {
    line: mutant.location?.start?.line ?? null,
    mutator: mutant.mutatorName ?? 'unknown',
    replacement: mutant.replacement ?? '',
  };
}

function mutantsWithStatus(entry, status) {
  return (entry.mutants ?? [])
    .filter((m) => m.status === status)
    .map(mutantDetail)
    .filter((m) => m.line !== null || m.mutator !== 'unknown');
}

export function evaluateFloor({ report, targets, minScore, minMutants }) {
  const index = reportIndex(report);
  const results = [];
  for (const raw of [...targets].toSorted()) {
    const target = normalizePath(raw);
    const entry = findFile(index, target);
    if (entry === undefined || !Array.isArray(entry.mutants)) {
      results.push({ target, status: 'absent' });
      continue;
    }
    const { score, killed, total } = scoreMutants(entry.mutants);
    if (total < minMutants) {
      results.push({ target, status: 'exempt', score, killed, total });
      continue;
    }
    const pass = score >= minScore;
    results.push({
      target,
      status: pass ? 'pass' : 'fail',
      score,
      killed,
      total,
      survivors: pass ? [] : mutantsWithStatus(entry, 'Survived'),
      noCoverage: pass ? [] : mutantsWithStatus(entry, 'NoCoverage'),
    });
  }
  return results;
}

function parseTargets() {
  const csv = argValue('--targets');
  const file = argValue('--targets-file');
  if (csv !== null) {
    return csv
      .split(',')
      .map((t) => t.trim())
      .filter((t) => t.length > 0);
  }
  if (file !== null) {
    return readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'));
  }
  return null;
}

export function run({ logStream } = {}) {
  const out = logStream ?? log;
  const reportPath = argValue('--report');
  const minScore = Number(argValue('--min-score') ?? DEFAULT_MIN_SCORE);
  const minMutants = Number(argValue('--min-mutants') ?? DEFAULT_MIN_MUTANTS);
  const targets = parseTargets();

  if (reportPath === null || targets === null || targets.length === 0) {
    out.error(
      'Usage: node scripts/check-mutation-floor.mjs --report <mutation.json> ' +
        '(--targets <csv> | --targets-file <path>) [--min-score 80] ' +
        '[--min-mutants 10]',
    );
    return 1;
  }
  if (!Number.isFinite(minScore) || !Number.isFinite(minMutants)) {
    out.error(
      'check-mutation-floor: --min-score/--min-mutants must be numbers.',
    );
    return 1;
  }
  if (!existsSync(reportPath)) {
    out.error(
      `check-mutation-floor: report not found: ${reportPath} - Stryker's ` +
        'json reporter must run before this gate.',
    );
    return 1;
  }

  let report;
  try {
    report = JSON.parse(readFileSync(reportPath, 'utf8'));
  } catch (error) {
    out.error(`check-mutation-floor: cannot parse ${reportPath}: ${error}`);
    return 1;
  }

  const results = evaluateFloor({ report, targets, minScore, minMutants });
  const failures = results.filter((r) => r.status === 'fail');
  const exempt = results.filter((r) => r.status === 'exempt');
  const absent = results.filter((r) => r.status === 'absent');

  for (const r of failures) {
    out.warn(
      `  ${r.target}: ${r.score.toFixed(1)}% ` +
        `(${r.killed}/${r.total} mutants killed) < floor ${minScore}%`,
    );
    for (const m of r.survivors ?? []) {
      out.warn(`    L${m.line ?? '?'} [${m.mutator}] -> "${m.replacement}"`);
    }
    for (const m of r.noCoverage ?? []) {
      out.warn(
        `    L${m.line ?? '?'} [${m.mutator}] -> "${m.replacement}" (no coverage)`,
      );
    }
  }
  out.info(
    `Mutation floor: ${results.length - failures.length - exempt.length - absent.length} passed, ` +
      `${exempt.length} exempt (<${minMutants} mutants), ` +
      `${absent.length} absent from report, ${failures.length} violation(s).`,
  );
  if (failures.length > 0) {
    out.error(
      'FAIL: changed files below the per-file mutation floor. Kill the ' +
        'surviving mutants with real assertions, or shrink the diff.',
    );
    return 1;
  }
  return 0;
}

if (invokedAsScript(import.meta.url)) {
  process.exitCode = run();
}
