// Git-fixture tests for check-diff-coverage.mjs run(): changed-file
// collection, baseline comparison, artifact lookup, and the CLI
// entrypoint including --update-baseline.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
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

function cli(root, args) {
  return runRepoScript('scripts/check-diff-coverage.mjs', [
    '--root',
    root,
    ...args,
  ]);
}

const repoAt = (lineHits, branchPaths, baselineEntry) =>
  makeBaselineRepo({ lineHits, branchPaths, baselineEntry });
// a.ts regresses 100% -> 50% against a FULL baseline.
const failingRepo = () => repoAt([1, 0], [[1, 0]], FULL);
// a.ts holds 100% against a HALF baseline.
const passingRepo = () => repoAt([1, 1], [[1, 1]], HALF);

test('run fails when coverage drops below the committed baseline', () => {
  // Baseline says 100%, artifact says 50% -> regression.
  assert.equal(run(failingRepo(), { baseRef: 'HEAD~1' }), 1);
});

test('run passes when coverage matches or beats the baseline', () => {
  assert.equal(run(passingRepo(), { baseRef: 'HEAD~1' }), 0);
});

test('run enforces the floor for files missing from the baseline', () => {
  // New file (no baseline entry), 50% coverage < default 80 floor.
  const failing = repoAt([1, 0], [[1, 0]], null);
  assert.equal(run(failing, { baseRef: 'HEAD~1' }), 1);
  // Same file at 100% passes the floor.
  const passing = repoAt([1, 1], [[1, 1]], null);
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
  const root = repoAt([1, 1], [[1, 1]], FULL);
  // Revert a.ts to v1 content so the only diff is... nothing changed vs
  // HEAD~1? a.ts still differs. Instead commit a docs-only change on top.
  writeTree(root, { 'docs/readme.md': '# hi\n' });
  commitAll(root, 'docs');
  assert.equal(run(root, { baseRef: 'HEAD~1' }), 0);
});

test('run exits before parsing artifacts when no target files changed', () => {
  // A malformed coverage artifact must never be read: the changed set is
  // empty, so the gate returns before collectArtifacts runs.
  const root = repoAt([1, 1], [[1, 1]], FULL);
  writeTree(root, {
    'apps/demo/coverage/coverage-final.json': '{not json',
    'docs/readme.md': '# hi\n',
  });
  commitAll(root, 'docs');
  assert.equal(run(root, { baseRef: 'HEAD~1' }), 0);
});

test('run only parses coverage artifacts for workspaces with changed targets', () => {
  // a.ts (apps/demo) is the only changed target; the malformed artifact in
  // apps/other must stay unread.
  const root = repoAt([1, 1], [[1, 1]], FULL);
  writeTree(root, {
    'apps/other/coverage/coverage-final.json': '{not json',
  });
  commitAll(root, 'unrelated artifact');
  assert.equal(run(root, { baseRef: 'HEAD~2' }), 0);
});

test('run skips unrelated malformed V8 artifacts for covered scripts', () => {
  const root = makeV8Repo({
    baseline: {
      version: 1,
      files: {
        'scripts/gate.mjs': { lines: { covered: 2, total: 2 } },
      },
    },
  });
  // No wanted file:// URL inside -> never JSON.parsed.
  writeTree(root, { 'coverage/v8-scripts/bad.json': '{not json' });
  assert.equal(run(root, { baseRef: 'HEAD~1' }), 0);
});

test('run still reports no-data when V8 artifacts exist but cover nothing wanted', () => {
  const root = makeRepo('dcov-nov8b-', {
    v2Files: { 'scripts/gate.mjs': 'export const g = 1;\n' },
    extra: { v1: { 'scripts/gate.mjs': '' } },
    coverageFiles: { [A_TS]: istanbulEntry([1, 1]) },
    baseline: { version: 1, files: {} },
  });
  // Artifact files exist, but the only V8 entry points at an unrelated
  // script - gate.mjs stays uncovered and must still fail no-data.
  const otherUrl = pathToFileURL(path.join(root, 'scripts', 'other.mjs')).href;
  writeTree(root, {
    'coverage/v8-scripts/other.json': JSON.stringify([
      {
        url: otherUrl,
        functions: [{ ranges: [{ startOffset: 0, endOffset: 9, count: 1 }] }],
      },
    ]),
  });
  assert.equal(run(root, { baseRef: 'HEAD~1' }), 1);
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
  const root = failingRepo();
  const result = cli(root, ['--update-baseline']);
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
  cli(root, ['--update-baseline']);
  assert.equal(readFileSync(file, 'utf8'), first);
});

test('CLI entrypoint evaluates the diff and reports violations', () => {
  const root = failingRepo();
  const result = cli(root, ['--base', 'HEAD~1']);
  assert.equal(result.status, 1);
  assert.match(result.stderr + result.stdout, /Diff coverage:/);
});
