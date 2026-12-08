// Git-fixture tests for check-diff-coverage.mjs run(): changed-line
// extraction, artifact lookup, report paths, and the CLI entrypoint.
import assert from 'node:assert/strict';
import test from 'node:test';
import { changedLineMap, run } from './check-diff-coverage.mjs';
import {
  commitAll,
  git,
  makeDiffRepo,
  makeEmptyExecRepo,
  makeNoDataRepo,
  makeV8Repo,
} from './diff-coverage-fixtures.mjs';
import { makeTmpRoot, runRepoScript, writeTree } from './spec-helpers.mjs';

const A_TS = 'apps/demo/src/a.ts';

test('changedLineMap reports added lines and untracked files', () => {
  const root = makeDiffRepo([1, 0]);
  const changed = changedLineMap(root, 'HEAD~1');
  assert.deepEqual([...changed.get(A_TS)], [2]);
  writeTree(root, { 'apps/demo/src/new.ts': 'export const n = 1;\n' });
  const withUntracked = changedLineMap(root, 'HEAD~1');
  assert.deepEqual([...withUntracked.get('apps/demo/src/new.ts')], [1]);
});

test('run fails when a changed line is uncovered, passes when covered', () => {
  const failing = run(makeDiffRepo([1, 0]), { minPct: 100 });
  assert.equal(failing, 1);
  const passing = run(makeDiffRepo([1, 1]), { minPct: 100 });
  assert.equal(passing, 0);
});

test('run skips cleanly without a base ref or coverage artifacts', () => {
  const noGit = makeTmpRoot('dcov-nogit-', {});
  assert.equal(run(noGit), 0);
  const noCov = makeTmpRoot('dcov-nocov-', {});
  git(noCov, ['init', '-qb', 'main']);
  writeTree(noCov, { 'apps/demo/src/a.ts': 'export const x = 1;\n' });
  commitAll(noCov, 'v1');
  git(noCov, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  writeTree(noCov, { 'apps/demo/src/a.ts': 'export const x = 2;\n' });
  commitAll(noCov, 'v2');
  assert.equal(run(noCov), 0);
});

test('run covers scripts targets through the V8 artifact path', () => {
  assert.equal(run(makeV8Repo(), { minPct: 100 }), 0);
});

test('run fails and names targets that have no coverage data', () => {
  assert.equal(run(makeNoDataRepo(), { minPct: 100 }), 1);
});

test('run passes when the diff has no executable changed lines', () => {
  assert.equal(run(makeEmptyExecRepo(), { minPct: 100 }), 0);
});

test('CLI entrypoint parses --root, --base, and --min-patch-coverage', () => {
  const root = makeDiffRepo([1, 1]);
  const result = runRepoScript('scripts/check-diff-coverage.mjs', [
    '--root',
    root,
    '--base',
    'HEAD~1',
    '--min-patch-coverage',
    '100',
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Diff coverage:/);
});
