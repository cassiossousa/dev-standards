// Tests for scripts/verify-pre-commit.mjs - run with
// `node --test scripts/verify-pre-commit.spec.mjs`.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { extractFailedJobs } from '../orchestrators/auto-prioritize.mjs';
import {
  main,
  runLintStaged,
  runStagedTests,
} from './verify-pre-commit.mjs';

function tempLog(content = '') {
  const dir = mkdtempSync(path.join(tmpdir(), 'pre-commit-check-'));
  const logPath = path.join(dir, 'failed.log');
  writeFileSync(logPath, content);
  return logPath;
}

const OK_SPAWN = () => {};
const FAIL_SPAWN = () => {
  throw new Error('lint-staged failed');
};
const OXLINT_FAILURE = 'FAIL oxlint\n';
// Consumers that vendor the gate would otherwise run the real
// check-new-code-tests --staged inside every main() spec - point the
// legacy cases at an absent path so they stay lint-staged-only.
const MISSING_SCRIPT = path.join(
  tmpdir(),
  'definitely-not-vendored-check-new-code-tests.mjs',
);

test('runLintStaged reports success when the spawn does not throw', () => {
  const result = runLintStaged(OK_SPAWN, tempLog());
  assert.equal(result.success, true);
  assert.deepEqual(result.failedJobs, []);
});

test('runLintStaged carries forward failed jobs recorded in the log', () => {
  const logPath = tempLog('FAIL oxlint\nFAIL prettier\n');
  const result = runLintStaged(FAIL_SPAWN, logPath);
  assert.equal(result.success, false);
  assert.deepEqual(result.failedJobs, ['oxlint', 'prettier']);
});

test('runLintStaged returns no failed jobs when the log is empty', () => {
  const result = runLintStaged(FAIL_SPAWN, tempLog());
  assert.equal(result.success, false);
  assert.deepEqual(result.failedJobs, []);
});

test('main returns 0 and clears the failed log on success', () => {
  const logPath = tempLog(OXLINT_FAILURE);
  const code = main({ spawn: OK_SPAWN, logPath, stagedScript: MISSING_SCRIPT });
  assert.equal(code, 0);
  assert.deepEqual(extractFailedJobs(logPath), []);
});

test('main returns 1 and records lint-staged when nothing failed before', () => {
  const logPath = tempLog();
  const code = main({
    spawn: FAIL_SPAWN,
    logPath,
    stagedScript: MISSING_SCRIPT,
  });
  assert.equal(code, 1);
  assert.equal(readFileSync(logPath, 'utf8'), 'FAIL lint-staged');
});

test('main preserves previously failed job names on failure', () => {
  const logPath = tempLog(OXLINT_FAILURE);
  const code = main({
    spawn: FAIL_SPAWN,
    logPath,
    stagedScript: MISSING_SCRIPT,
  });
  assert.equal(code, 1);
  assert.equal(readFileSync(logPath, 'utf8'), 'FAIL oxlint');
});

const OK_STAGED = () => {};
const FAIL_STAGED = () => {
  throw new Error('no test file in this change');
};

test('runStagedTests skips when the consumer does not vendor the gate', () => {
  const result = runStagedTests(FAIL_STAGED, MISSING_SCRIPT);
  assert.equal(result.success, true);
  assert.equal(result.skipped, true);
});

test('runStagedTests reports spawn failures', () => {
  const result = runStagedTests(FAIL_STAGED, fileURLToPath(import.meta.url));
  assert.equal(result.success, false);
  assert.equal(result.skipped, false);
});

test('main blocks before lint-staged when the staged gate fails', () => {
  const logPath = tempLog();
  let lintRan = false;
  const code = main({
    spawn: () => {
      lintRan = true;
    },
    logPath,
    stagedSpawn: FAIL_STAGED,
    stagedScript: fileURLToPath(import.meta.url),
  });
  assert.equal(code, 1);
  assert.equal(lintRan, false);
  assert.equal(readFileSync(logPath, 'utf8'), 'FAIL new-code-tests');
});

test('main proceeds to lint-staged when the staged gate passes', () => {
  const logPath = tempLog();
  const code = main({
    spawn: OK_SPAWN,
    logPath,
    stagedSpawn: OK_STAGED,
    stagedScript: fileURLToPath(import.meta.url),
  });
  assert.equal(code, 0);
});

test('main proceeds when the staged gate script is absent', () => {
  const logPath = tempLog();
  const code = main({
    spawn: OK_SPAWN,
    logPath,
    stagedSpawn: FAIL_STAGED,
    stagedScript: MISSING_SCRIPT,
  });
  assert.equal(code, 0);
});
