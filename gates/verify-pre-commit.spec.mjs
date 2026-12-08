// Tests for scripts/verify-pre-commit.mjs - run with
// `node --test scripts/verify-pre-commit.spec.mjs`.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { extractFailedJobs } from '../orchestrators/auto-prioritize.mjs';
import { main, runLintStaged } from './verify-pre-commit.mjs';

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
  const code = main({ spawn: OK_SPAWN, logPath });
  assert.equal(code, 0);
  assert.deepEqual(extractFailedJobs(logPath), []);
});

test('main returns 1 and records lint-staged when nothing failed before', () => {
  const logPath = tempLog();
  const code = main({ spawn: FAIL_SPAWN, logPath });
  assert.equal(code, 1);
  assert.equal(readFileSync(logPath, 'utf8'), 'FAIL lint-staged');
});

test('main preserves previously failed job names on failure', () => {
  const logPath = tempLog(OXLINT_FAILURE);
  const code = main({ spawn: FAIL_SPAWN, logPath });
  assert.equal(code, 1);
  assert.equal(readFileSync(logPath, 'utf8'), 'FAIL oxlint');
});
