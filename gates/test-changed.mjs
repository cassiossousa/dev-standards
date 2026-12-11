import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gateConfig } from './gate-config.mjs';
import { gitEnv } from './git-env.mjs';
import { createLogger } from './logger.mjs';

// Dev accelerator, NOT a gate: runs only the Jest specs related to the
// working-tree changes via --findRelatedTests, instead of the full suite.
// verify-all/verify-push still run everything - never wire this into them.
// Deterministic: git + jest module graph only, sorted output, arg-array
// spawn (no shell), explicit exit codes.

const log = createLogger('test-changed');
const ROOT = fileURLToPath(new URL('..', import.meta.url));

// Above this many changed files per workspace the change is broad enough
// that related-tests selection saves little - run that workspace's whole
// Jest suite instead of risking Windows command-line length limits.
export const FULL_SUITE_FILE_THRESHOLD = 100;

// Prefix → Jest config, declared per repo in standards.config.json ->
// gateConfig.testChanged.jestWorkspaces ([{ prefix, config }]). Anything
// outside these prefixes has no Jest specs.
const JEST_WORKSPACES = (
  Array.isArray(gateConfig().testChanged?.jestWorkspaces)
    ? gateConfig().testChanged.jestWorkspaces
    : []
).filter((w) => typeof w?.prefix === 'string' && typeof w?.config === 'string');

function git(args) {
  return execFileSync('git', args, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    env: gitEnv(),
  });
}

function gitNameOnly(args) {
  return git(args)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

function changedFiles() {
  const files = new Set([
    ...gitNameOnly(['diff', '--name-only', 'HEAD']),
    // Untracked files - deletions are dropped by the existsSync filter below.
    ...gitNameOnly(['ls-files', '--others', '--exclude-standard']),
  ]);

  const baseIndex = process.argv.indexOf('--base');
  if (baseIndex !== -1) {
    const ref = process.argv[baseIndex + 1];
    if (!ref) {
      log.error('test-changed: --base requires a git ref');
      process.exit(2);
    }
    for (const file of gitNameOnly(['diff', '--name-only', `${ref}...HEAD`])) {
      files.add(file);
    }
  }

  return [...files]
    .map((f) => f.replaceAll('\\', '/'))
    .filter(
      (f) => f && existsSync(join(ROOT, f)) && statSync(join(ROOT, f)).isFile(),
    )
    .toSorted();
}

// Bucket repo-relative changed paths into per-workspace Jest runs. Pure -
// exported for scripts/test-changed.spec.mjs. `workspaces` defaults to the
// consumer's gateConfig.testChanged.jestWorkspaces; specs inject fixtures.
export function planRuns(files, workspaces = JEST_WORKSPACES) {
  const byWorkspace = new Map();
  const unowned = [];
  for (const file of files) {
    const ws = workspaces.find((w) => file.startsWith(w.prefix));
    if (!ws) {
      unowned.push(file);
      continue;
    }
    if (!byWorkspace.has(ws.config)) byWorkspace.set(ws.config, []);
    byWorkspace.get(ws.config).push(join(ROOT, file));
  }
  const runs = [...byWorkspace.entries()]
    .toSorted()
    .map(([config, targets]) => ({
      config,
      targets,
      fullSuite: targets.length > FULL_SUITE_FILE_THRESHOLD,
    }));
  return { runs, unowned };
}

function findJestBin() {
  let dir = ROOT;
  for (;;) {
    const candidate = join(dir, 'node_modules', 'jest', 'bin', 'jest.js');
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) {
      throw new Error('jest bin not found - run npm install first');
    }
    dir = parent;
  }
}

function runWorkspace(jestBin, { config, targets, fullSuite }) {
  const args = [jestBin, '--config', join(ROOT, config)];
  if (fullSuite) {
    log.info(
      `test-changed: ${targets.length} files changed in ${config} - running its full Jest suite.`,
    );
  } else {
    args.push('--findRelatedTests', ...targets);
    log.info(
      `test-changed: ${config} - ${targets.length} changed file(s), running related specs.`,
    );
  }

  const result = spawnSync(process.execPath, args, {
    cwd: ROOT,
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  return result.status === 0;
}

function main() {
  const files = changedFiles();
  if (files.length === 0) {
    log.info('test-changed: no changed files - nothing to run.');
    return 0;
  }

  const { runs, unowned } = planRuns(files);
  if (unowned.length > 0) {
    log.info(
      `test-changed: ${unowned.length} changed file(s) outside Jest workspaces ignored.`,
    );
  }
  if (runs.length === 0) {
    log.info('test-changed: no changed files belong to a Jest workspace.');
    return 0;
  }

  const jestBin = findJestBin();
  // map (not forEach) runs every workspace before every() short-circuits -
  // a failing workspace must not skip the remaining suites.
  const results = runs.map((run) => runWorkspace(jestBin, run));
  const allOk = results.every(Boolean);
  return allOk ? 0 : 1;
}

const invokedAsScript =
  process.argv[1] &&
  resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);

if (invokedAsScript) {
  process.exitCode = main();
}
