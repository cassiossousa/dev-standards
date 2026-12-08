// Tests for scripts/check-diff-size.mjs - run with
// `node --test scripts/check-diff-size.spec.mjs`. The gate shells out to git,
// so end-to-end cases build throwaway repos with two commits: the first is
// the diff base, the second carries the measured change.
import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluate, parseArgs } from './check-diff-size.mjs';
import {
  commitAll,
  runScript,
  withGitRepo,
  writeTree,
} from './spec-helpers.mjs';

const SCRIPT = 'scripts/check-diff-size.mjs';
const PREFIX = 'diff-size-';

function twoCommitRepo(files, secondFiles, fn, secondMessage = 'change') {
  return withGitRepo(PREFIX, files, (dir) => {
    commitAll(dir, 'base');
    writeTree(dir, secondFiles);
    commitAll(dir, secondMessage);
    return fn(dir);
  });
}

function overBudgetSecond() {
  return Object.fromEntries(
    Array.from({ length: 5 }, (_, i) => [`f${i}.txt`, 'x\n']),
  );
}

function overBudgetRepo(fn, secondMessage) {
  return twoCommitRepo(
    { 'a.txt': 'x\n' },
    overBudgetSecond(),
    fn,
    secondMessage,
  );
}

function runOverBudget(dir) {
  return runScript(dir, SCRIPT, ['--base', 'HEAD~1', '--fail', '3']);
}

test('parseArgs: defaults and overrides', () => {
  const argv = ['node', 'script', '--base', 'HEAD~2', '--fail', '9'];
  const args = parseArgs(argv);
  assert.equal(args.base, 'HEAD~2');
  assert.equal(args.fail, 9);
  assert.equal(args.warn, 40);
  assert.equal(args.marker, 'large-change');
});

test('evaluate: thresholds and marker suppression', () => {
  const cases = [
    [{ count: 5, markerPresent: false }, 'ok'],
    [{ count: 50, markerPresent: false }, 'warn'],
    [{ count: 130, markerPresent: false }, 'fail'],
    [{ count: 130, markerPresent: true }, 'warn'],
  ];
  for (const [over, expected] of cases) {
    assert.equal(evaluate({ warn: 40, fail: 120, ...over }), expected);
  }
});

test('pass: small diff reports file count and OK', () => {
  twoCommitRepo({ 'a.txt': 'x\n' }, { 'b.txt': 'x\n' }, (dir) => {
    const result = runScript(dir, SCRIPT, ['--base', 'HEAD~1']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Diff size: 1 file\(s\) changed/);
    assert.match(result.stdout, /Diff-size check OK/);
  });
});

test('falsification: over-fail diff without marker exits 1', () => {
  overBudgetRepo((dir) => {
    const result = runOverBudget(dir);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /exceeds the 3-file blast-radius budget/);
    assert.match(result.stderr, /epic-chunk/);
  });
});

test('pass: over-fail diff suppressed by large-change marker', () => {
  overBudgetRepo((dir) => {
    const result = runOverBudget(dir);
    assert.equal(result.status, 0, result.stderr);
  }, 'large-change: approved bulk edit');
});

test('warn: over-warn but under-fail exits 0 with advisory', () => {
  const second = Object.fromEntries(
    Array.from({ length: 4 }, (_, i) => [`f${i}.txt`, 'x\n']),
  );
  twoCommitRepo({ 'a.txt': 'x\n' }, second, (dir) => {
    const result = runScript(dir, SCRIPT, [
      '--base',
      'HEAD~1',
      '--warn',
      '2',
      '--fail',
      '10',
    ]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /above the 2-file advisory budget/);
  });
});

test('pass: missing base ref skips instead of failing', () => {
  withGitRepo(PREFIX, { 'a.txt': 'x\n' }, (dir) => {
    commitAll(dir, 'only commit');
    const result = runScript(dir, SCRIPT);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /skipped: no merge-base/);
  });
});

test('falsification: marker in base commit does not suppress', () => {
  withGitRepo(PREFIX, { 'a.txt': 'x\n' }, (dir) => {
    commitAll(dir, 'large-change: base already marked');
    writeTree(dir, overBudgetSecond());
    commitAll(dir, 'unmarked change');
    const result = runScript(dir, SCRIPT, ['--base', 'HEAD~1', '--fail', '3']);
    assert.equal(result.status, 1);
  });
});
