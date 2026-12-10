// Git-fixture tests for check-diff-coverage.mjs run(): changed-file
// collection, baseline comparison, artifact lookup, and the CLI
// entrypoint including --update-baseline.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { run } from './check-diff-coverage.mjs';
import {
  commitAll,
  istanbulEntry,
  makeBaselineRepo,
  makeRepo,
  makeV8Repo,
} from './diff-coverage-fixtures.mjs';
import { makeTmpRoot, runRepoScript, writeTree } from './spec-helpers.mjs';

const A_TS = 'apps/demo/src/a.ts';

const FULL = {
  lines: { covered: 2, total: 2 },
  branches: { covered: 2, total: 2 },
};
const HALF = {
  lines: { covered: 1, total: 2 },
  branches: { covered: 1, total: 2 },
};

test('run fails when coverage drops below the committed baseline', () => {
  // Baseline says 100%, artifact says 50% -> regression.
  const root = makeBaselineRepo({
    lineHits: [1, 0],
    branchPaths: [[1, 0]],
    baselineEntry: FULL,
  });
  assert.equal(run(root, { baseRef: 'HEAD~1' }), 1);
});

test('run passes when coverage matches or beats the baseline', () => {
  const root = makeBaselineRepo({
    lineHits: [1, 1],
    branchPaths: [[1, 1]],
    baselineEntry: HALF,
  });
  assert.equal(run(root, { baseRef: 'HEAD~1' }), 0);
});

test('run enforces the floor for files missing from the baseline', () => {
  // New file (no baseline entry), 50% coverage < default 80 floor.
  const failing = makeBaselineRepo({
    lineHits: [1, 0],
    branchPaths: [[1, 0]],
    baselineEntry: null,
  });
  assert.equal(run(failing, { baseRef: 'HEAD~1' }), 1);
  // Same file at 100% passes the floor.
  const passing = makeBaselineRepo({
    lineHits: [1, 1],
    branchPaths: [[1, 1]],
    baselineEntry: null,
  });
  assert.equal(run(passing, { baseRef: 'HEAD~1' }), 0);
});

test('run skips cleanly without a baseline or coverage artifacts', () => {
  const noBaseline = makeRepo('dcov-nobase-', {
    coverageFiles: { [A_TS]: istanbulEntry([1, 1]) },
  });
  assert.equal(run(noBaseline, { baseRef: 'HEAD~1' }), 0);

  const noCov = makeRepo('dcov-nocov-', {
    baseline: { version: 1, files: {} },
  });
  assert.equal(run(noCov, { baseRef: 'HEAD~1' }), 0);
});

test('run skips when there is no base ref', () => {
  const root = makeTmpRoot('dcov-nogit-', {});
  assert.equal(run(root), 0);
});

test('run passes when the diff has no changed target files', () => {
  const root = makeBaselineRepo({
    lineHits: [1, 1],
    branchPaths: [[1, 1]],
    baselineEntry: FULL,
  });
  // Revert a.ts to v1 content so the only diff is... nothing changed vs
  // HEAD~1? a.ts still differs. Instead commit a docs-only change on top.
  writeTree(root, { 'docs/readme.md': '# hi\n' });
  commitAll(root, 'docs');
  assert.equal(run(root, { baseRef: 'HEAD~1' }), 0);
});

test('run excuses istanbul-excluded files but fails V8 files with no data', () => {
  // Artifact exists (covers other.ts) but a.ts has no entry -> skipped.
  const excluded = makeRepo('dcov-excl-', {
    coverageFiles: {
      'apps/demo/src/other.ts': istanbulEntry([1]),
    },
    baseline: { version: 1, files: {} },
  });
  assert.equal(run(excluded, { baseRef: 'HEAD~1' }), 0);

  // scripts/gate.mjs changed with no V8 entry -> no-data violation.
  const noV8 = makeRepo('dcov-nov8-', {
    v2Files: { 'scripts/gate.mjs': 'export const g = 1;\n' },
    extra: { v1: { 'scripts/gate.mjs': '' } },
    coverageFiles: { [A_TS]: istanbulEntry([1, 1]) },
    baseline: { version: 1, files: {} },
  });
  assert.equal(run(noV8, { baseRef: 'HEAD~1' }), 1);
});

test('run honors diff-coverage allowlist entries', () => {
  const root = makeBaselineRepo({
    lineHits: [1, 0],
    branchPaths: [[1, 0]],
    baselineEntry: FULL,
  });
  writeTree(root, {
    '.regression-gate-allowlist.json': JSON.stringify([
      {
        path: A_TS,
        reason: 'entry point cannot be measured',
        category: 'entrypoint',
        scope: 'diff-coverage',
      },
    ]),
  });
  // Allowlist written post-commit: collectChangedFiles diffs base...HEAD
  // plus working tree, so the uncommitted allowlist file itself is not a
  // target; the gate reads it from disk.
  assert.equal(run(root, { baseRef: 'HEAD~1' }), 0);
});

test('run covers scripts targets through the V8 artifact path', () => {
  const root = makeV8Repo({
    baseline: {
      version: 1,
      files: {
        'scripts/gate.mjs': { lines: { covered: 2, total: 2 } },
      },
    },
  });
  assert.equal(run(root, { baseRef: 'HEAD~1' }), 0);
});

test('--update-baseline writes a deterministic baseline from artifacts', () => {
  const root = makeBaselineRepo({
    lineHits: [1, 0],
    branchPaths: [[1, 0]],
    baselineEntry: FULL,
  });
  const result = runRepoScript('scripts/check-diff-coverage.mjs', [
    '--root',
    root,
    '--update-baseline',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const file = path.join(root, '.coverage-baseline.json');
  assert.ok(existsSync(file));
  const written = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(written.version, 1);
  assert.deepEqual(written.files[A_TS], {
    lines: { covered: 1, total: 2 },
    branches: { covered: 1, total: 2 },
  });
  // Second run is byte-identical (deterministic).
  const first = readFileSync(file, 'utf8');
  runRepoScript('scripts/check-diff-coverage.mjs', [
    '--root',
    root,
    '--update-baseline',
  ]);
  assert.equal(readFileSync(file, 'utf8'), first);
});

test('CLI entrypoint evaluates the diff and reports violations', () => {
  const root = makeBaselineRepo({
    lineHits: [1, 0],
    branchPaths: [[1, 0]],
    baselineEntry: FULL,
  });
  const result = runRepoScript('scripts/check-diff-coverage.mjs', [
    '--root',
    root,
    '--base',
    'HEAD~1',
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr + result.stdout, /Diff coverage:/);
});
