import { createLogger } from './logger.mjs';
import { stepLabel } from './verify-suites.mjs';

const log = createLogger('verify-all');

function isFailure(result) {
  return result.code !== 0 && result.notExecuted !== true;
}

function countFailed(results) {
  return results.filter(isFailure).length;
}

function formatStepLine(result) {
  const isSkipped = result.notExecuted === true;
  const status = stepStatus(result, isSkipped);
  const lines = [
    `${status} ${stepLabel(result.step ?? result.job)} (${result.ms}ms)`,
  ];
  appendFailureTail(lines, result, isSkipped);
  appendSkipTail(lines, result, isSkipped);
  return lines;
}

function stepStatus(result, isSkipped) {
  if (isSkipped) return 'NOT RUN';
  return isFailure(result) ? 'FAIL' : 'ok  ';
}

function appendFailureTail(lines, result, isSkipped) {
  if (!isFailure(result) || isSkipped) return;
  const tail = result.tail.trim().split('\n').slice(-15).join('\n');
  if (tail) lines.push(tail);
}

function appendSkipTail(lines, result, isSkipped) {
  if (!isSkipped) return;
  lines.push(result.tail.trim());
}

export function formatSummary(
  results,
  { keepGoing = false, total, failedJobs = [], notExecutedJobs = [] } = {},
) {
  const failed = countFailed(results);
  if (failed === 0) return successSummary(results, keepGoing);
  const skipped = computeSkipped(results, total, keepGoing);
  return failureSummary(failed, skipped, failedJobs, notExecutedJobs);
}

function computeSkipped(results, total, keepGoing) {
  if (keepGoing) return 0;
  return Math.max(0, (total ?? results.length) - results.length);
}

function successSummary(results, keepGoing) {
  return keepGoing
    ? `all ${results.length} step(s) passed`
    : 'verify-all passed';
}

function failureSummary(failed, skipped, failedJobs, notExecutedJobs) {
  const lines = [
    `${failed} step(s) failed${skipped > 0 ? ` (${skipped} step(s) not run)` : ''}`,
  ];
  if (failedJobs.length > 0) {
    lines.push(`Failed steps: ${failedJobs.join(', ')}`);
  }
  if (notExecutedJobs.length > 0) {
    lines.push(`Not executed: ${notExecutedJobs.join(', ')}`);
  }
  return lines.join('\n');
}

export function formatReport(results, options = {}) {
  const { keepGoing = false, total = results.length } = options;
  const lines = results.flatMap(formatStepLine);
  const summary = formatSummary(results, { keepGoing, total, ...options });
  lines.push(...summary.split('\n'));
  return lines.join('\n');
}

export function liveProgress() {
  return {
    onStart: (step, index, total) => {
      log.step(index + 1, total, stepLabel(step));
    },
    onDone: (result) => {
      const lines = formatStepLine(result);
      if (isFailure(result)) {
        log.error(lines[0]);
        if (lines.length > 1) log.error(lines.slice(1).join('\n'));
      } else if (result.notExecuted === true) {
        log.info(lines[0]);
        if (lines.length > 1) log.error(lines.slice(1).join('\n'));
      } else {
        log.info(lines[0]);
      }
    },
  };
}
