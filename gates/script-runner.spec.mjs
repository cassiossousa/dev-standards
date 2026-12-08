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
