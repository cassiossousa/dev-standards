import { existsSync, readFileSync, writeFileSync } from 'node:fs';

export function extractFailedJobs(logPath) {
  if (!existsSync(logPath)) return [];
  const content = readFileSync(logPath, 'utf8');
  const failedJobs = [];
  const lines = content.split('\n');
  for (const line of lines) {
    // Match lines like: ERROR [script-name] FAIL job-name or ERROR [script-name] Failed jobs: job1, job2
    const match = line.match(/FAIL\s+([^\s(]+)/);
    if (match) {
      failedJobs.push(match[1]);
    }
    const failedListMatch = line.match(/Failed jobs?:\s*([^\n]+)/);
    if (failedListMatch) {
      const jobs = failedListMatch[1].split(',').map((j) => j.trim());
      failedJobs.push(...jobs);
    }
  }
  return [...new Set(failedJobs)]; // Remove duplicates
}

export function saveFailedJobs(logPath, failedJobs) {
  if (failedJobs.length === 0) {
    if (existsSync(logPath)) {
      writeFileSync(logPath, '');
    }
    return;
  }
  const content = failedJobs.map((job) => `FAIL ${job}`).join('\n');
  writeFileSync(logPath, content);
}

export function getAutoPrioritizedJobs(
  jobs,
  logPath,
  explicitPrioritized = [],
) {
  // If explicit prioritization is provided, use it
  if (explicitPrioritized.length > 0) {
    return explicitPrioritized;
  }

  // Otherwise, try to auto-detect from failed log
  const failedJobs = extractFailedJobs(logPath);
  if (failedJobs.length > 0) {
    // Filter to only jobs that exist in the current plan
    const jobIds = new Set(jobs.map((job) => job.id));
    const jobNames = new Set(jobs.map((job) => job.name));
    return failedJobs.filter((job) => jobIds.has(job) || jobNames.has(job));
  }

  return [];
}

export function prioritizeWithAutoDetection(jobs, options = {}) {
  const { logPath, prioritized = [] } = options;
  const autoPrioritized = getAutoPrioritizedJobs(jobs, logPath, prioritized);

  if (autoPrioritized.length > 0) {
    // Import prioritizeJobs dynamically to avoid circular dependency
    return import('./script-plan-scheduler.mjs').then(({ prioritizeJobs }) =>
      prioritizeJobs(jobs, autoPrioritized),
    );
  }

  return jobs;
}
