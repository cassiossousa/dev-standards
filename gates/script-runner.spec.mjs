import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  formatJobLabel,
  isMainModule,
  runJob,
  runPipeline,
} from './script-runner.mjs';

test('isMainModule matches only the resolved entry script', () => {
  const scriptPath = path.resolve('scripts/verify-all.mjs');
  const scriptUrl = pathToFileURL(scriptPath).href;
  assert.equal(isMainModule(scriptUrl, scriptPath), true);
  assert.equal(isMainModule('file:///other/script.mjs', scriptPath), false);
  assert.equal(isMainModule(scriptUrl, undefined), false);
});

test('runJob validates argv and captures output using the injected process runner', async () => {
  const invalid = await runJob({});
  assert.equal(invalid.code, 1);
  assert.match(invalid.tail, /argv is required/);

  const result = await runJob({
    argv: [process.execPath, '-e', 'process.stdout.write("runner-output")'],
    cwd: process.cwd(),
    timeoutMs: 15_000,
  });
  assert.equal(result.code, 0);
  assert.match(result.tail, /runner-output/);
});

test('runJob marks timed-out jobs instead of reporting a generic failure', async () => {
  const result = await runJob({
    argv: [process.execPath, '-e', 'setTimeout(()=>{},30000)'],
    cwd: process.cwd(),
    timeoutMs: 200,
  });
  assert.equal(result.timedOut, true);
  assert.equal(result.code, 124);
  assert.match(result.tail, /TIMEOUT: killed after 200ms/);
});

test('runJob does not let a clean-looking tail hide the timeout', async () => {
  const result = await runJob({
    argv: [
      process.execPath,
      '-e',
      'console.log("no violations");setTimeout(()=>{},30000)',
    ],
    cwd: process.cwd(),
    // Generous budget: the child's stdout must flush before the kill or
    // the tail legitimately contains only the TIMEOUT marker.
    timeoutMs: 2_000,
  });
  assert.equal(result.timedOut, true);
  assert.match(result.tail, /TIMEOUT/);
  assert.match(result.tail, /no violations/);
});

// POSIX only: on Windows child.kill() is TerminateProcess, which no
// signal handler can trap, so the first kill already ends the child.
const posixOnly = process.platform === 'win32' ? test.skip : test;
posixOnly(
  'runJob escalates to SIGKILL when the child ignores SIGTERM',
  async () => {
    const result = await runJob({
      argv: [
        process.execPath,
        '-e',
        'process.on("SIGTERM",()=>{});setTimeout(()=>{},30000)',
      ],
      cwd: process.cwd(),
      timeoutMs: 200,
    });
    assert.equal(result.timedOut, true);
    assert.equal(result.code, 124);
  },
);

test('runPipeline rejects on the first failure and includes captured output', async () => {
  const calls = [];
  const jobs = ['first', 'failed', 'skipped'].map((name) => ({ name }));
  await assert.rejects(
    runPipeline(jobs, {
      run: async (job) => {
        calls.push(job.name);
        return {
          job,
          code: job.name === 'failed' ? 1 : 0,
          ms: 1,
          tail: job.name === 'failed' ? 'command failed' : '',
        };
      },
    }),
    /failed failed with exit code 1\ncommand failed/,
  );
  assert.deepEqual(calls, ['first', 'failed']);
});

test('formatJobLabel includes scope and file count', () => {
  assert.equal(
    formatJobLabel({
      name: 'prettier',
      scope: 'apps/job-tracker',
      fileCount: 12,
    }),
    'apps/job-tracker | prettier (12 files)',
  );
});
