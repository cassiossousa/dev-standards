import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_JOB_TIMEOUT_MS,
  LONG_RUNNING_JOB_TIMEOUT_MS,
  resolveConcurrency,
  runParallel,
  runPlan,
  runSequential,
} from './script-orchestrator.mjs';

function sequentialFailureProbe() {
  const calls = [];
  const jobs = ['first', 'second', 'last'].map((name) => ({ name }));
  const run = async (job) => {
    calls.push(job.name);
    return { job, code: job.name === 'second' ? 1 : 0 };
  };
  return { calls, jobs, run };
}

const successfulRun = async (job) => ({ job, code: 0, ms: 1, tail: '' });

test('exports bounded timeout policy and concurrency', () => {
  assert.equal(DEFAULT_JOB_TIMEOUT_MS, 120_000);
  assert.equal(LONG_RUNNING_JOB_TIMEOUT_MS, 600_000);
  assert.equal(resolveConcurrency({ concurrency: 100 }), 8);
  assert.equal(resolveConcurrency({ concurrency: 0 }), 1);
  assert.equal(resolveConcurrency({ concurrency: 3 }), 3);
});

test('sequential execution fails fast unless keep-going is enabled', async () => {
  const { calls, jobs, run } = sequentialFailureProbe();
  const stopped = await runSequential(jobs, { run });
  assert.deepEqual(calls, ['first', 'second']);
  assert.equal(stopped.failed, 1);
  assert.equal(stopped.results.length, 2);

  calls.length = 0;
  const continued = await runSequential(jobs, { keepGoing: true, run });
  assert.deepEqual(calls, ['first', 'second', 'last']);
  assert.equal(continued.failed, 1);
});

test('sequential and parallel plans require execution callbacks', async () => {
  await assert.rejects(
    runSequential([{ name: 'task' }]),
    /callback is required/,
  );
  await assert.rejects(runParallel([{ name: 'task' }]), /callback is required/);
  assert.throws(
    () => runPlan([{ id: 'task', name: 'task' }]),
    /callback is required/,
  );
});

test('parallel execution respects the concurrency limit', async () => {
  let active = 0;
  let maxActive = 0;
  const jobs = Array.from({ length: 6 }, (_, index) => ({
    id: `job-${index}`,
    name: `job-${index}`,
  }));
  const run = async (job) => {
    active += 1;
    maxActive = Math.max(active, maxActive);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
    return { job, code: 0, ms: 5, tail: '' };
  };
  await runParallel(jobs, { concurrency: 2, run });
  assert.equal(maxActive, 2);
});

test('plans schedule dependencies and block failed dependents', async () => {
  const calls = [];
  const jobs = [
    { id: 'setup', name: 'setup' },
    { id: 'unrelated', name: 'unrelated' },
    { id: 'dependent', name: 'dependent', dependsOn: ['setup'] },
  ];
  const result = await runPlan(jobs, {
    parallel: true,
    keepGoing: true,
    run: async (job) => {
      calls.push(job.id);
      return {
        job,
        code: job.id === 'setup' ? 1 : 0,
        ms: 1,
        tail: '',
      };
    },
  });
  assert.deepEqual(calls, ['setup', 'unrelated']);
  assert.equal(result.failed, 1);
  assert.equal(result.notExecuted, 1);
  assert.match(result.results[2].tail, /prerequisite.*setup/);
});

test('blocked jobs propagate transitively and are never counted as failures', async () => {
  const calls = [];
  const jobs = [
    { id: 'setup', name: 'setup' },
    { id: 'dependent', name: 'dependent', dependsOn: ['setup'] },
    { id: 'grandchild', name: 'grandchild', dependsOn: ['dependent'] },
  ];
  const result = await runPlan(jobs, {
    run: async (job) => {
      calls.push(job.id);
      return {
        job,
        code: job.id === 'setup' ? 1 : 0,
        ms: 1,
        tail: '',
      };
    },
  });
  assert.deepEqual(calls, ['setup']);
  assert.equal(result.failed, 1);
  assert.equal(result.notExecuted, 2);
  assert.deepEqual(result.failedJobs, ['setup']);
  assert.deepEqual(result.notExecutedJobs.toSorted(), [
    'dependent',
    'grandchild',
  ]);
  const blocked = result.results.filter((r) => r.notExecuted === true);
  assert.equal(blocked.length, 2);
  for (const r of blocked) assert.notEqual(r.code, 0);
});

test('plans reject duplicate ids, missing prerequisites, and dependency cycles', async () => {
  await assert.rejects(
    runPlan([{ id: '', name: 'task' }], { run: successfulRun }),
    /non-empty id/,
  );
  await assert.rejects(
    runPlan(
      [
        { id: 'same', name: 'first' },
        { id: 'same', name: 'second' },
      ],
      { run: successfulRun },
    ),
    /Duplicate planned job id/,
  );
  await assert.rejects(
    runPlan([{ id: 'task', name: 'task', dependsOn: ['missing'] }], {
      run: successfulRun,
    }),
    /Unknown prerequisite/,
  );
  await assert.rejects(
    runPlan(
      [
        { id: 'first', name: 'first', dependsOn: ['second'] },
        { id: 'second', name: 'second', dependsOn: ['first'] },
      ],
      { run: successfulRun },
    ),
    /prerequisite cycle/,
  );
});
