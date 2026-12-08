#!/usr/bin/env node

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  extractFailedJobs,
  saveFailedJobs,
} from '../orchestrators/auto-prioritize.mjs';
import { prioritizeJobs } from '../orchestrators/script-plan-scheduler.mjs';
import { createLogger } from './logger.mjs';
import { isMainModule } from './script-runner.mjs';
import {
  formatReport,
  formatSummary,
  liveProgress,
} from './verify-all-formatting.mjs';
import {
  forwardedScriptFlags,
  npmScriptArgs,
  runSteps,
} from './verify-step-runner.mjs';
import {
  stepLabel,
  VERIFY_AGENT_STEPS,
  VERIFY_ALL_STEPS,
  VERIFY_PUSH_STEPS,
  VERIFY_SUITES,
} from './verify-suites.mjs';

const log = createLogger('verify-all');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAILED_LOG = path.join(ROOT, '.verify-all-failed.log');

export {
  formatReport,
  formatSummary,
  forwardedScriptFlags,
  liveProgress,
  npmScriptArgs,
  runSteps,
  stepLabel,
  VERIFY_AGENT_STEPS,
  VERIFY_ALL_STEPS,
  VERIFY_PUSH_STEPS,
  VERIFY_SUITES,
};

function removeOption(rest, option, count = 1) {
  const index = rest.indexOf(option);
  return index === -1 ? [] : rest.splice(index, count);
}

function argumentError(rest, suite, suites) {
  if (rest.length > 0) {
    return `unknown argument(s): ${rest.join(', ')}`;
  }
  if (!(suite in suites)) {
    return `unknown suite "${suite}" (expected: ${Object.keys(suites).join(', ')})`;
  }
  return null;
}

function extractFailedSteps(logPath) {
  return extractFailedJobs(logPath);
}

function captureConsoleOutput() {
  const lines = [];
  const originalLog = console.log;
  const originalError = console.error;
  console.log = (...args) => {
    lines.push(args.join(' '));
    originalLog.apply(console, args);
  };
  console.error = (...args) => {
    lines.push(args.join(' '));
    originalError.apply(console, args);
  };
  return {
    lines,
    restore: () => {
      console.log = originalLog;
      console.error = originalError;
    },
  };
}

function handleRunResult({
  results,
  failed,
  failedJobs,
  notExecutedJobs,
  steps,
  parsed,
}) {
  const hasNotExecuted = notExecutedJobs.length > 0;
  const tail = hasNotExecuted ? 'not run because prerequisite(s) failed' : '';
  const tag = log.statusTag(failed > 0 ? 1 : 0, tail);
  const summary = formatSummary(results, {
    keepGoing: parsed.keepGoing,
    total: steps.length,
    failedJobs,
    notExecutedJobs,
  });
  if (failed > 0) {
    log.error(`${summary} ${tag}`);
    process.exitCode = 1;
    saveFailedJobs(FAILED_LOG, failedJobs);
  } else {
    log.info(`${summary} ${tag}`);
    saveFailedJobs(FAILED_LOG, []);
  }
}

function getPrioritizedSteps() {
  // Auto-prioritization is handled by extractFailedSteps from the orchestrator
  const autoPrioritized = extractFailedSteps(FAILED_LOG);
  if (autoPrioritized.length > 0) {
    log.info(`Auto-detected failed steps: ${autoPrioritized.join(', ')}`);
  }
  return autoPrioritized;
}

function parseBasicFlags(argv) {
  const keepGoing = argv.includes('--keep-going');
  const parallel = argv.includes('--parallel');
  const rest = [...argv];
  const suiteOption = removeOption(rest, '--suite', 2);
  const suite = suiteOption.length === 0 ? 'all' : (suiteOption[1] ?? '');
  for (const flag of ['--keep-going', '--parallel']) {
    removeOption(rest, flag);
  }
  return { keepGoing, parallel, rest, suite };
}

function buildParseResult({ keepGoing, parallel, rest, suite }, suites) {
  const error = argumentError(rest, suite, suites);
  if (error !== null) return { error };
  const result = { keepGoing, suite };
  if (parallel) result.parallel = true;
  return result;
}

export function parseArgs(argv, suites = VERIFY_SUITES) {
  const { keepGoing, parallel, rest, suite } = parseBasicFlags(argv);
  // Auto-prioritization is handled by the orchestrator
  return buildParseResult({ keepGoing, parallel, rest, suite }, suites);
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.error) {
    log.error(`verify-all: ${parsed.error}`);
    log.error(
      `usage: node scripts/verify-all.mjs [--suite ${Object.keys(VERIFY_SUITES).join('|')}] [--keep-going] [--parallel]`,
    );
    process.exitCode = 2;
    return;
  }

  const prioritized = getPrioritizedSteps();
  const steps = prioritizeJobs(VERIFY_SUITES[parsed.suite], prioritized);
  log.info(`Running suite: ${parsed.suite} (${steps.length} steps)`);
  if (prioritized.length > 0) {
    log.info(`Prioritized steps: ${prioritized.join(', ')}`);
  }

  const { restore } = captureConsoleOutput();
  try {
    const { results, failed, failedJobs, notExecutedJobs } = await runSteps(
      steps,
      {
        keepGoing: parsed.keepGoing,
        parallel: parsed.parallel,
        ...liveProgress(),
      },
    );
    handleRunResult({
      results,
      failed,
      failedJobs,
      notExecutedJobs,
      steps,
      parsed,
    });
  } finally {
    restore();
  }
}

if (isMainModule(import.meta.url)) await main();
