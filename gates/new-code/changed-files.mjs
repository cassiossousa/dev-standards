// Changed-file collection for the coverage gates - git plumbing kept
// separate so gate modules stay under the file-size lint budget.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { gitEnv } from '../git-env.mjs';

const BASE_REFS = ['origin/main', 'origin/HEAD', 'main'];

export function git(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    env: gitEnv(),
  }).trim();
}

function gitTry(args, cwd) {
  try {
    return git(args, cwd);
  } catch {
    return '';
  }
}

export function resolveBase(root, baseRef = null) {
  if (baseRef) return baseRef;
  for (const ref of BASE_REFS) {
    const mergeBase = gitTry(['merge-base', 'HEAD', ref], root);
    if (mergeBase) return mergeBase;
  }
  return null;
}

function normalizePaths(output, root) {
  return output
    .split('\n')
    .map((line) => line.trim().replaceAll('\\', '/'))
    .filter((file) => file && existsSync(path.join(root, file)))
    .toSorted();
}

const DIFF_ARGS = ['diff', '--name-only', '--diff-filter=ACMR'];

export function collectChangedFiles(root, base) {
  const files = new Set();
  const collect = (output) => {
    for (const file of normalizePaths(output, root)) files.add(file);
  };
  collect(gitTry([...DIFF_ARGS, `${base}...HEAD`], root));
  collect(gitTry([...DIFF_ARGS, 'HEAD'], root));
  collect(gitTry(['ls-files', '--others', '--exclude-standard'], root));
  return [...files].toSorted();
}
