// Sentinel for jobs blocked by failed prerequisites: non-zero so every
// consumer counting `code !== 0` treats blocked work as not-passed, and
// flagged `notExecuted` so reporters can exclude it from real failures.
export const BLOCKED_JOB_CODE = -1;

function indexJobs(jobs) {
  const indexes = new Map();
  for (const [index, job] of jobs.entries()) {
    if (typeof job.id !== 'string' || job.id.length === 0) {
      throw new Error('Every planned job requires a non-empty id');
    }
    if (indexes.has(job.id)) {
      throw new Error(`Duplicate planned job id: ${job.id}`);
    }
    indexes.set(job.id, index);
  }
  return indexes;
}

export function computeJobResults(results) {
  const failed = results.filter(
    (result) => result.code !== 0 && result.notExecuted !== true,
  );
  const notExecuted = results.filter((result) => result.notExecuted === true);
  return {
    results,
    failed: failed.length,
    notExecuted: notExecuted.length,
    failedJobs: failed.map((r) => r.job?.id ?? r.step?.id ?? 'unknown'),
    notExecutedJobs: notExecuted.map(
      (r) => r.job?.id ?? r.step?.id ?? 'unknown',
    ),
  };
}

function addDependencies(job, toPrioritize, queue) {
  for (const dep of job.dependsOn ?? []) {
    if (!toPrioritize.has(dep)) {
      toPrioritize.add(dep);
      queue.push(dep);
    }
  }
}

function findJob(current, jobsById, jobsByName) {
  return jobsById.get(current) || jobsByName.get(current);
}

function collectDependencies(jobs, prioritizedIds) {
  const toPrioritize = new Set(prioritizedIds);
  const jobsById = new Map(jobs.map((job) => [job.id, job]));
  const jobsByName = new Map(jobs.map((job) => [job.name, job]));
  const queue = [...prioritizedIds];

  while (queue.length > 0) {
    const current = queue.shift();
    const job = findJob(current, jobsById, jobsByName);
    if (job) {
      addDependencies(job, toPrioritize, queue);
    }
  }
  return toPrioritize;
}

export function prioritizeJobs(jobs, prioritizedIds) {
  if (prioritizedIds.length === 0) return jobs;
  const toPrioritize = collectDependencies(jobs, prioritizedIds);
  const prioritized = [];
  const remaining = [];
  for (const job of jobs) {
    if (toPrioritize.has(job.id) || toPrioritize.has(job.name)) {
      prioritized.push(job);
    } else {
      remaining.push(job);
    }
  }
  return [...prioritized, ...remaining];
}

function assertDependenciesExist(jobs, indexes) {
  for (const job of jobs) {
    for (const dependency of job.dependsOn ?? []) {
      if (!indexes.has(dependency)) {
        throw new Error(`Unknown prerequisite "${dependency}" for "${job.id}"`);
      }
    }
  }
}

function assertAcyclic(jobs) {
  const pending = new Set(jobs.map((job) => job.id));
  while (pending.size > 0) {
    const ready = jobs.filter(
      (job) =>
        pending.has(job.id) &&
        (job.dependsOn ?? []).every((dependency) => !pending.has(dependency)),
    );
    if (ready.length === 0) {
      throw new Error('Script plan contains a prerequisite cycle');
    }
    for (const job of ready) pending.delete(job.id);
  }
}

function validatePlan(jobs) {
  const indexes = indexJobs(jobs);
  assertDependenciesExist(jobs, indexes);
  assertAcyclic(jobs);
  return indexes;
}

function failedDependencies(job, resultsById) {
  return (job.dependsOn ?? []).filter(
    (dependency) => resultsById.get(dependency).code !== 0,
  );
}

function makeBlockedResult(job, failed) {
  return {
    job,
    code: BLOCKED_JOB_CODE,
    notExecuted: true,
    ms: 0,
    tail: `not run because prerequisite(s) failed: ${failed.join(', ')}`,
  };
}

function blockedResult(job, resultsById) {
  const dependencies = job.dependsOn ?? [];
  const completed = dependencies.every((dependency) =>
    resultsById.has(dependency),
  );
  if (!completed) return null;
  const failed = failedDependencies(job, resultsById);
  return failed.length === 0 ? null : makeBlockedResult(job, failed);
}

function markBlockedJobs(state) {
  const { jobs, pending, resultsById, indexes, onDone } = state;
  for (const job of jobs) {
    if (!pending.has(job.id)) continue;
    const result = blockedResult(job, resultsById);
    if (result === null) continue;
    resultsById.set(job.id, result);
    pending.delete(job.id);
    onDone?.(result, indexes.get(job.id), jobs.length);
  }
}

function findReadyJob(jobs, pending, resultsById) {
  return jobs.find(
    (job) =>
      pending.has(job.id) &&
      (job.dependsOn ?? []).every((dependency) => resultsById.has(dependency)),
  );
}

function startReadyJobs(state, run) {
  const { jobs, pending, resultsById, indexes, active, limit, onStart } = state;
  while (active.size < limit && !state.stopLaunching) {
    const job = findReadyJob(jobs, pending, resultsById);
    if (!job) break;
    pending.delete(job.id);
    onStart?.(job, indexes.get(job.id), jobs.length);
    active.set(
      job.id,
      run(job).then((result) => ({ job, result })),
    );
  }
}

function normalizeResult(job, result) {
  return result.job ? result : { ...result, job };
}

async function settleNextJob(state, { keepGoing, indexes, onDone }) {
  const settled = await Promise.race(state.active.values());
  state.active.delete(settled.job.id);
  const result = normalizeResult(settled.job, settled.result);
  state.resultsById.set(settled.job.id, result);
  onDone?.(result, indexes.get(settled.job.id), state.jobs.length);
  if (result.code !== 0 && !keepGoing) state.stopLaunching = true;
}

function summarize(jobs, resultsById) {
  const results = jobs
    .map((job) => resultsById.get(job.id))
    .filter((result) => result !== undefined);
  return computeJobResults(results);
}

async function drivePlan(state, { run, keepGoing, indexes, onDone }) {
  while (state.pending.size > 0 || state.active.size > 0) {
    markBlockedJobs(state);
    startReadyJobs(state, run);
    if (state.active.size === 0) break;
    await settleNextJob(state, { keepGoing, indexes, onDone });
  }
}

export async function runPlan(
  jobs,
  {
    parallel = false,
    keepGoing = false,
    concurrency,
    run,
    onStart,
    onDone,
    runJob,
    resolveConcurrency,
  },
) {
  const indexes = validatePlan(jobs);
  const state = {
    jobs,
    indexes,
    resultsById: new Map(),
    pending: new Set(jobs.map((job) => job.id)),
    active: new Map(),
    limit: parallel ? resolveConcurrency({ concurrency }) : 1,
    stopLaunching: false,
    onStart,
    onDone,
  };
  await drivePlan(state, {
    run: run ?? runJob,
    keepGoing,
    indexes,
    onDone,
  });
  return summarize(jobs, state.resultsById);
}
