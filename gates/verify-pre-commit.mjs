#!/usr/bin/env node
// Pre-commit hook with auto-prioritization for failed checks

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  extractFailedJobs,
  saveFailedJobs,
} from '../orchestrators/auto-prioritize.mjs';
import { createLogger } from './logger.mjs';
import { isMainModule } from './script-runner.mjs';

const log = createLogger('pre-commit');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAILED_LOG = path.join(ROOT, '.pre-commit-failed.log');

function spawnLintStaged() {
  execFileSync('npm', ['run', 'lint-staged'], {
    cwd: ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
}

export function runLintStaged(spawn = spawnLintStaged, failedLog = FAILED_LOG) {
  try {
    spawn();
    return { success: true, failedJobs: [] };
  } catch (error) {
    // Extract failed jobs from error output
    const failedJobs = extractFailedJobs(failedLog);
    return { success: false, failedJobs, error };
  }
}

function reportFailure(result, logPath) {
  // Save failed jobs for next run
  const failedJobs =
    result.failedJobs.length > 0 ? result.failedJobs : ['lint-staged'];
  saveFailedJobs(logPath, failedJobs);
  log.error(`pre-commit checks failed: ${failedJobs.join(', ')}`);
  return 1;
}

export function main({ spawn = spawnLintStaged, logPath = FAILED_LOG } = {}) {
  // Check for previously failed jobs
  const previousFailures = extractFailedJobs(logPath);
  if (previousFailures.length > 0) {
    log.info(`Previous failures detected: ${previousFailures.join(', ')}`);
    log.info('Running lint-staged with priority on failed checks...');
  }

  const result = runLintStaged(spawn, logPath);

  if (result.success) {
    // Clear failed log on success
    saveFailedJobs(logPath, []);
    log.info('pre-commit checks passed');
    return 0;
  }
  return reportFailure(result, logPath);
}

if (isMainModule(import.meta.url)) {
  process.exitCode = main();
}
