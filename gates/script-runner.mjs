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
  const status = result.code === 0 ? 'ok  ' : 'FAIL';
  return `${status} ${formatJobLabel(result.job)} (${result.ms}ms)`;
}

function captureOutput(chunk, job, output) {
  output.tail = (output.tail + chunk).slice(-8000);
  if (job.streamOutput) process.stdout.write(chunk);
}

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
  const timeout = setTimeout(
    () => child.kill(),
    job.timeoutMs ?? DEFAULT_JOB_TIMEOUT_MS,
  );
  const done = (code) => {
    clearTimeout(timeout);
    resolve({
      job,
      code: code ?? 1,
      ms: Math.round(performance.now() - start),
      tail: output.tail,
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
