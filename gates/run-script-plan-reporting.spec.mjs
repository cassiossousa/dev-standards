// Tests for reporting functions in scripts/run-script-plan.mjs - run with `node --test scripts/run-script-plan-reporting.spec.mjs`.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildNotExecutedTail,
  reportFailure,
  reportJob,
  reportPlanResult,
} from './run-script-plan.mjs';

function mockConsole(output, errors) {
  const originalLog = console.log;
  const originalError = console.error;
  const originalExitCode = process.exitCode;
  console.log = (line) => output.push(line);
  console.error = (line) => errors.push(line);
  return {
    restoreConsole: () => {
      console.log = originalLog;
      console.error = originalError;
      process.exitCode = originalExitCode;
    },
  };
}

test('reportJob writes failed job details to stderr', () => {
  const output = [];
  const errors = [];
  const { restoreConsole } = mockConsole(output, errors);
  try {
    reportJob({
      code: 1,
      job: { scope: 'repo-wide', name: 'check' },
      ms: 3,
      tail: 'failure detail',
    });
  } finally {
    restoreConsole();
  }
  assert.match(output.join('\n'), /FAIL repo-wide \| check \(3ms\)/);
  assert.match(errors.join('\n'), /failure detail/);
});

test('buildNotExecutedTail returns reason when jobs were not executed', () => {
  assert.equal(
    buildNotExecutedTail(['job1', 'job2']),
    'not run because prerequisite(s) failed',
  );
  assert.equal(buildNotExecutedTail([]), '');
});

test('reportFailure logs failed and not executed jobs', () => {
  const output = [];
  const errors = [];
  const { restoreConsole } = mockConsole(output, errors);
  try {
    reportFailure(2, ['job1', 'job2'], ['job3'], '[FAIL]');
    assert.match(errors.join('\n'), /Script plan failed: 2 job\(s\) failed/);
    assert.match(errors.join('\n'), /Failed jobs: job1, job2/);
    assert.match(errors.join('\n'), /Not executed: job3/);
    assert.equal(process.exitCode, 1);
  } finally {
    restoreConsole();
  }
});

test('reportPlanResult reports success and failure', () => {
  const output = [];
  const errors = [];
  const { restoreConsole } = mockConsole(output, errors);
  try {
    reportPlanResult([{ step: { name: 'job1' } }], 0, [], []);
    assert.match(output.join('\n'), /Script plan completed: 1 job\(s\) \[OK\]/);
    reportPlanResult(
      [{ step: { name: 'job1' } }, { step: { name: 'job2' } }],
      1,
      ['job1'],
      ['job2'],
    );
    assert.match(errors.join('\n'), /Script plan failed: 1 job\(s\) failed/);
    assert.equal(process.exitCode, 1);
  } finally {
    restoreConsole();
  }
});
