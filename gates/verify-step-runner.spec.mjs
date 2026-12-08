import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { LONG_RUNNING_JOB_TIMEOUT_MS } from '../orchestrators/script-orchestrator.mjs';
import { formatReport } from './verify-all.mjs';
import {
  npmInvocation,
  npmScriptArgs,
  runStep,
  runSteps,
  timeoutForStep,
} from './verify-step-runner.mjs';

const fakeSteps = [
  { name: 'a', args: [] },
  { name: 'b', args: [] },
  { name: 'c', args: [] },
];
const CHECK_COMMAND = 'check';
const BUILD_STEP = 'build';
const BUNDLE_STEP = 'check-bundle-budget';
const DIFF_COVERAGE_STEP = 'check-diff-coverage';
const CHECK_SCRIPTS = 'check-scripts';
const CHECK_COVERAGE = 'check-coverage';
const LINT_STEP = 'check-lint';
const CHECK_PRETTIER = 'check-prettier';
const UI_WORKSPACE = '@career-hub/ui';
const WORKSPACE_FLAG = '--workspace';

test('npmInvocation supports npm-cli and Windows shell fallbacks', () => {
  assert.deepEqual(npmInvocation(['run', CHECK_COMMAND], 'npm-cli.js'), {
    argv: [process.execPath, 'npm-cli.js', 'run', CHECK_COMMAND],
  });
  assert.deepEqual(npmInvocation(['run', CHECK_COMMAND], ''), {
    argv: [
      process.platform === 'win32' ? 'npm.cmd' : 'npm',
      'run',
      CHECK_COMMAND,
    ],
    shell: process.platform === 'win32',
  });
});

test('long-running verification steps receive the extended timeout', () => {
  assert.equal(
    timeoutForStep({ name: CHECK_SCRIPTS }),
    LONG_RUNNING_JOB_TIMEOUT_MS,
  );
  assert.equal(
    timeoutForStep({ name: LINT_STEP }),
    LONG_RUNNING_JOB_TIMEOUT_MS,
  );
  assert.equal(
    timeoutForStep({ name: CHECK_PRETTIER }),
    LONG_RUNNING_JOB_TIMEOUT_MS,
  );
  assert.equal(timeoutForStep({ name: 'check-fast' }), undefined);
});

test('test-scripts receives parallel and keep-going options', () => {
  assert.deepEqual(
    npmScriptArgs(
      { name: CHECK_SCRIPTS, args: [] },
      { keepGoing: true, parallel: true },
    ),
    ['run', CHECK_SCRIPTS, '--', '--keep-going', '--parallel'],
  );
});

const SPEC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HAS_ORCHESTRATION_SCRIPT = existsSync(
  path.join(SPEC_ROOT, 'package.json'),
) &&
  'check-script-orchestration' in
    JSON.parse(readFileSync(path.join(SPEC_ROOT, 'package.json'), 'utf8'))
      .scripts;

test(
  'runStep executes a real quick script and captures its result',
  // Exercises a consumer npm script - dev-standards has none of its own.
  { skip: !HAS_ORCHESTRATION_SCRIPT },
  async () => {
    const step = { name: 'check-script-orchestration', args: [] };
    const result = await runStep(step);
    assert.equal(result.step, step);
    assert.equal(result.code, 0);
    assert.match(result.tail, /script orchestration: passed/);
  },
);

function fakeRun(codes) {
  const calls = [];
  const run = async (step) => {
    calls.push(step.name);
    const index = fakeSteps.findIndex((item) => item.name === step.name);
    return {
      step,
      code: codes[index] ?? 0,
      ms: 1,
      tail: codes[index] ? 'boom output' : '',
    };
  };
  return { run, calls };
}

test('fail-fast stops at the first failing step', async () => {
  const { run, calls } = fakeRun([0, 1, 0]);
  const { results, failed } = await runSteps(fakeSteps, { run });
  assert.deepEqual(calls, ['a', 'b']);
  assert.equal(results.length, 2);
  assert.equal(failed, 1);
});
test('keep-going runs every step and counts all failures', async () => {
  const { run, calls } = fakeRun([0, 1, 1]);
  const { results, failed } = await runSteps(fakeSteps, {
    keepGoing: true,
    run,
  });
  assert.deepEqual(calls, ['a', 'b', 'c']);
  assert.equal(results.length, 3);
  assert.equal(failed, 2);
});
test('sequential keep-going skips steps whose prerequisites failed', async () => {
  const calls = [];
  const steps = [
    { id: BUILD_STEP, name: BUILD_STEP, args: [] },
    { id: LINT_STEP, name: LINT_STEP, args: [] },
    {
      id: 'bundle',
      name: BUNDLE_STEP,
      args: [],
      dependsOn: [BUILD_STEP],
    },
  ];
  const run = async (step) => {
    calls.push(step.id);
    return { step, code: step.id === BUILD_STEP ? 1 : 0, ms: 1, tail: '' };
  };
  const result = await runSteps(steps, { keepGoing: true, run });
  assert.deepEqual(calls, [BUILD_STEP, LINT_STEP]);
  assert.equal(result.results.length, steps.length);
});
test('parallel keep-going runs every step concurrently', async () => {
  let active = 0;
  let maxActive = 0;
  const calls = [];
  const run = async (step) => {
    calls.push(step.name);
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
    const index = fakeSteps.findIndex(
      (candidate) => candidate.name === step.name,
    );
    return { step, code: index === 1 ? 1 : 0, ms: 5, tail: '' };
  };
  const { results, failed } = await runSteps(fakeSteps, {
    keepGoing: true,
    parallel: true,
    run,
  });
  assert.equal(results.length, 3);
  assert.equal(failed, 1);
  assert.equal(maxActive, 3);
  assert.deepEqual(calls.toSorted(), ['a', 'b', 'c']);
});
test('parallel verification waits for build and coverage prerequisites', async () => {
  const completed = new Set();
  const steps = [
    { id: BUILD_STEP, name: BUILD_STEP, args: [] },
    { id: 'scripts', name: CHECK_SCRIPTS, args: [] },
    {
      id: 'coverage',
      name: CHECK_COVERAGE,
      args: [WORKSPACE_FLAG, UI_WORKSPACE],
    },
    {
      id: 'bundle',
      name: BUNDLE_STEP,
      args: [],
      dependsOn: [BUILD_STEP],
    },
    {
      id: 'diff-coverage',
      name: 'check-diff-coverage',
      args: [],
      dependsOn: ['scripts', 'coverage'],
    },
  ];
  const run = async (step) => {
    if (step.name === BUNDLE_STEP) assert.ok(completed.has(BUILD_STEP));
    if (step.name === DIFF_COVERAGE_STEP) {
      assert.ok(completed.has(CHECK_SCRIPTS));
      assert.ok(completed.has(CHECK_COVERAGE));
    }
    await new Promise((resolve) => setTimeout(resolve, 2));
    completed.add(step.name);
    return { step, code: 0, ms: 2, tail: '' };
  };
  const result = await runSteps(steps, {
    keepGoing: true,
    parallel: true,
    run,
  });
  assert.equal(result.failed, 0);
  assert.equal(result.results.length, steps.length);
});
test('formatReport marks failures, shows output tail, and counts skips', () => {
  const results = [
    { step: fakeSteps[0], code: 0, ms: 5, tail: '' },
    { step: fakeSteps[1], code: 1, ms: 7, tail: 'line1\nboom output' },
  ];
  const report = formatReport(results, { keepGoing: false, total: 3 });
  assert.match(report, /ok +npm run a \(5ms\)/);
  assert.match(report, /FAIL npm run b \(7ms\)/);
  assert.match(report, /boom output/);
  assert.match(report, /1 step\(s\) failed \(1 step\(s\) not run\)/);
});
test('formatReport keep-going reports all steps passed', () => {
  const results = [{ step: fakeSteps[0], code: 0, ms: 1, tail: '' }];
  const report = formatReport(results, { keepGoing: true, total: 1 });
  assert.match(report, /all 1 step\(s\) passed/);
});
test('failedJobs and notExecutedJobs use stepLabel instead of raw IDs', async () => {
  const steps = [
    {
      id: `${CHECK_COVERAGE}|--|--workspace|${UI_WORKSPACE}`,
      name: CHECK_COVERAGE,
      args: ['--', '--workspace', UI_WORKSPACE],
    },
    { id: `${LINT_STEP}|`, name: LINT_STEP, args: [] },
    {
      id: 'check-dead-code|',
      name: 'check-dead-code',
      args: [],
      dependsOn: ['check-lint|'],
    },
  ];
  const calls = [];
  const run = async (step) => {
    calls.push(step.id);
    const shouldFail = step.name === LINT_STEP;
    return {
      step,
      code: shouldFail ? 1 : 0,
      ms: 1,
      tail: shouldFail ? 'check-lint failed' : '',
    };
  };
  const result = await runSteps(steps, { keepGoing: true, run });
  assert.deepEqual(result.failedJobs, ['npm run check-lint']);
  assert.deepEqual(result.notExecutedJobs, ['npm run check-dead-code']);
});
