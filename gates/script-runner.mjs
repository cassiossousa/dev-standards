#!/usr/bin/env node

import { spawn } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_JOB_TIMEOUT_MS,
  runSequential,
} from '../orchestrators/script-orchestrator.mjs';

export function isMainModule(metaUrl, scriptPath = process.argv[1]) {
  return (
    scriptPath !== undefined &&
    metaUrl === pathToFileURL(path.resolve(scriptPath)).href
  );
}

export function formatJobLabel(job) {
  const scope = job.scope ?? 'repo-wide';
  const count =
    typeof job.fileCount === 'number'
      ? ` (${job.fileCount} file${job.fileCount === 1 ? '' : 's'})`
      : '';
  return `${scope} | ${job.name}${count}`;
}

export function formatJobResult(result) {
  const status = result.timedOut
    ? 'TIMEOUT'
    : result.code === 0
      ? 'ok  '
      : 'FAIL';
  return `${status} ${formatJobLabel(result.job)} (${result.ms}ms)`;
}

function captureOutput(chunk, job, output) {
  output.tail = (output.tail + chunk).slice(-8000);
  if (job.streamOutput) process.stdout.write(chunk);
}

// GNU timeout(1) convention: 124 marks "killed by the time limit", distinct
// from any exit code the child could produce itself.
const TIMEOUT_EXIT_CODE = 124;
// Grace period between SIGTERM and SIGKILL so children that trap SIGTERM
// cannot hang the plan forever; on Windows kill() is TerminateProcess and
// the escalation is a no-op.
const KILL_ESCALATION_MS = 5_000;

function runChild(job, resolve) {
  const start = performance.now();
  const child = spawn(job.argv[0], job.argv.slice(1), {
    cwd: job.cwd,
    env: job.env,
    shell: job.shell ?? false,
    windowsHide: true,
  });
  const output = { tail: '' };
  const capture = (chunk) => captureOutput(chunk, job, output);
  child.stdout?.on('data', capture);
  child.stderr?.on('data', capture);
  const timeoutMs = job.timeoutMs ?? DEFAULT_JOB_TIMEOUT_MS;
  let timedOut = false;
  let escalation;
  const timeout = setTimeout(() => {
    timedOut = true;
    child.kill();
    escalation = setTimeout(() => child.kill('SIGKILL'), KILL_ESCALATION_MS);
    escalation.unref?.();
  }, timeoutMs);
  const done = (code) => {
    clearTimeout(timeout);
    if (escalation !== undefined) clearTimeout(escalation);
    const ms = Math.round(performance.now() - start);
    resolve({
      job,
      code: timedOut ? TIMEOUT_EXIT_CODE : (code ?? 1),
      timedOut,
      ms,
      // The marker leads the tail: reporters print only the tail on failure,
      // and a clean-looking last line ("no violations") must not read as
      // the reason the job failed.
      tail: timedOut
        ? `TIMEOUT: killed after ${timeoutMs}ms\n${output.tail}`
        : output.tail,
    });
  };
  child.on('error', () => done(1));
  child.on('close', done);
}

export function runJob(job) {
  if (!Array.isArray(job.argv) || job.argv.length === 0) {
    return Promise.resolve({
      job,
      code: 1,
      ms: 0,
      tail: 'invalid job: argv is required',
    });
  }
  return new Promise((resolve) => {
    runChild(job, resolve);
  });
}

export async function runPipeline(jobs, options = {}) {
  const result = await runSequential(jobs, {
    ...options,
    keepGoing: false,
    run: options.run ?? runJob,
  });
  if (result.failed === 0) return result;

  const failure = result.results.find((item) => item.code !== 0);
  if (!failure) throw new Error('Pipeline failed without a result.');
  const detail = failure.tail.trim();
  throw new Error(
    `${failure.job.name} failed with exit code ${failure.code}` +
      (detail ? `\n${detail}` : ''),
  );
}
