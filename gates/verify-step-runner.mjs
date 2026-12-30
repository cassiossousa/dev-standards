import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LONG_RUNNING_JOB_TIMEOUT_MS,
  runPlan,
} from '../orchestrators/script-orchestrator.mjs';
import { gateConfig } from './gate-config.mjs';
import { runJob } from './script-runner.mjs';
import { stepLabel } from './verify-suites.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHECK_COVERAGE_SCRIPT = 'check-coverage';
// Script-name classes below are overridable per repo via
// standards.config.json -> gateConfig.verify:
//   nestedParallel:   step names that fan out to their own --parallel plan
//   longRunning:      step names that get LONG_RUNNING_JOB_TIMEOUT_MS
//   stepTimeouts:     { stepName: timeoutMs } explicit per-step budgets
const verifyConfig = gateConfig().verify ?? {};
const NESTED_PARALLEL_SCRIPTS = new Set(
  Array.isArray(verifyConfig.nestedParallel)
    ? verifyConfig.nestedParallel
    : [
        'check-fast',
        'check-lint',
        'lint-fix',
        'build',
        'check-architecture',
        'check-bundle-budget',
        'check-mutation-diff',
        'check-mutation-core',
        'check-test',
        CHECK_COVERAGE_SCRIPT,
        'check-scripts',
        'check-e2e',
      ],
);
const LONG_RUNNING_SCRIPTS = new Set(
  Array.isArray(verifyConfig.longRunning)
    ? verifyConfig.longRunning
    : ['check-lint', 'check-prettier', 'check-scripts', CHECK_COVERAGE_SCRIPT],
);
const STEP_TIMEOUTS =
  verifyConfig.stepTimeouts && typeof verifyConfig.stepTimeouts === 'object'
    ? verifyConfig.stepTimeouts
    : {};
// check-coverage wraps the whole jest coverage plan (portfolio +
// job-tracker serial suites); the job-tracker suite alone exceeds the
// generic 10min job timeout, so the step needs its own budget.
const COVERAGE_STEP_TIMEOUT_MS = 1_800_000;

function supportsNestedFanOut(step) {
  return (
    NESTED_PARALLEL_SCRIPTS.has(step.name) && !step.args.includes('--workspace')
  );
}

function selectedFlags({ keepGoing = false, parallel = false } = {}) {
  const flags = [];
  if (keepGoing) flags.push('--keep-going');
  if (parallel) flags.push('--parallel');
  return flags;
}

export function forwardedScriptFlags(step, options = {}) {
  if (!supportsNestedFanOut(step)) return [];
  return selectedFlags(options);
}

export function npmScriptArgs(step, options = {}) {
  const args = ['run', step.name, ...step.args];
  const flags = forwardedScriptFlags(step, options);
  if (flags.length === 0) return args;
  if (args.includes('--')) args.push(...flags);
  else args.push('--', ...flags);
  return args;
}

export function npmInvocation(args, cli = process.env.npm_execpath) {
  if (cli) return { argv: [process.execPath, cli, ...args] };
  const windows = process.platform === 'win32';
  return {
    argv: [windows ? 'npm.cmd' : 'npm', ...args],
    shell: windows,
  };
}

export function timeoutForStep(step) {
  const configured = STEP_TIMEOUTS[step.name];
  if (Number.isFinite(configured)) return configured;
  if (step.name === CHECK_COVERAGE_SCRIPT) return COVERAGE_STEP_TIMEOUT_MS;
  return LONG_RUNNING_SCRIPTS.has(step.name)
    ? LONG_RUNNING_JOB_TIMEOUT_MS
    : undefined;
}

export async function runStep(step, options = {}) {
  const invocation = npmInvocation(npmScriptArgs(step, options));
  const result = await runJob({
    name: stepLabel(step),
    scope: 'repo-wide',
    ...invocation,
    cwd: ROOT,
    timeoutMs: timeoutForStep(step),
    streamOutput: true,
  });
  return {
    step,
    code: result.code,
    timedOut: result.timedOut,
    ms: result.ms,
    tail: result.tail,
  };
}

export async function runSteps(
  steps,
  { keepGoing = false, parallel = false, run, onStart, onDone } = {},
) {
  const execute = run ?? ((step) => runStep(step, { keepGoing, parallel }));
  const wrappedRun = async (step) => {
    const result = await execute(step);
    return {
      ...result,
      job: result.job ?? step,
      step: result.step ?? step,
    };
  };
  const plan = steps.map((step, index) => ({
    ...step,
    id: step.id ?? `${step.name}|${step.args.join('|')}|${index}`,
    dependsOn: step.dependsOn ?? [],
  }));
  const planResult = await runPlan(plan, {
    parallel,
    keepGoing,
    run: wrappedRun,
    onStart,
    onDone,
  });
  const failed = planResult.results.filter(
    (result) => result.code !== 0 && result.notExecuted !== true,
  );
  const notExecuted = planResult.results.filter(
    (result) => result.notExecuted === true,
  );
  return {
    ...planResult,
    failedJobs: failed.map((r) => stepLabel(r.step ?? r.job)),
    notExecutedJobs: notExecuted.map((r) => stepLabel(r.step ?? r.job)),
  };
}
