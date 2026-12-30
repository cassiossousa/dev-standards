import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'coverage',
  '.git',
  '.standards',
  '.stryker-tmp',
  '.next',
  '.turbo',
  '.cache',
  '.output',
  '.wxt',
  '.vercel',
  '.memlab',
  '.lighthouseci',
  'playwright-report',
  'test-results',
  'generated',
  // Python envs/caches - third-party files are not repo code.
  '.venv',
  'venv',
  '.tox',
  '.nox',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
]);

/** Recursively yields file paths under `dir`, skipping SKIP_DIRS. */
export function* walk(dir, include = () => true) {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      yield* walk(full, include);
    } else if (include(full)) {
      yield full;
    }
  }
}
