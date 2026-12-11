#!/usr/bin/env node
// check-tree.mjs - deterministic workspace tree-structure gate.
//
// Architecture is DATA, not code: every layout rule lives in
// scripts/tree-rules/<workspace>.mjs (auto-discovered, sorted by name). This
// engine only expands globs, scans `git ls-files`, and reports violations -
// evolve the architecture by editing a rule module, never this file. A new
// rule TYPE (required-files, import direction, ...) is the only reason to
// touch the engine.
//
// Naming boundary: the gate owns filename SHAPE/PLACEMENT - which glob may
// exist where (e.g. `entrypoints/*.content.ts` admits only WXT content
// scripts). Letter-CASING (camelCase/PascalCase) stays with ESLint
// check-file; do not duplicate it here.
//
// Rule module shape (export default):
//   {
//     workspace: 'apps/<name>' | '$root',
//     dirs:  [...globs],  // every dir holding a tracked file must match one
//     files: [...globs],  // every tracked file must match one
//     forbid?: { dirs: [names], files: [names] }, // basename denylist
//     dirName?: RegExp,   // optional basename regex every dir must match
//   }
// Non-'$root' rules claim files under `workspace/`; '$root' claims the rest.
// Globs are '/'-separated: '*' matches any chars within one segment,
// '**' matches zero or more whole segments.

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { gitEnv } from './git-env.mjs';
import { createLogger } from './logger.mjs';
import { resolveRootArg } from './repo-root.mjs';
import { invokedAsScript } from './script-cli.mjs';

const log = createLogger('check-tree');
const RULES_DIR = path.join('scripts', 'tree-rules');
const MAX_HINT_PATTERNS = 12;

function segmentMatcher(segment) {
  const source = segment
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  const re = new RegExp(`^${source}$`);
  return (value) => re.test(value);
}

// matchGlob('src/**', 'src') -> true ('**' may consume zero segments).
export function matchGlob(pattern, relPath) {
  const p = pattern.split('/');
  const s = relPath.split('/');
  const memo = new Map();
  function star(i, j) {
    for (let k = j; k <= s.length; k += 1) {
      if (rec(i + 1, k)) return true;
    }
    return false;
  }
  function step(i, j) {
    if (i === p.length) return j === s.length;
    if (p[i] === '**') return star(i, j);
    return j < s.length && segmentMatcher(p[i])(s[j]) && rec(i + 1, j + 1);
  }
  function rec(i, j) {
    const key = `${i}:${j}`;
    if (!memo.has(key)) memo.set(key, step(i, j));
    return memo.get(key);
  }
  return rec(0, 0);
}

function ancestorDirs(relPath) {
  const parts = relPath.split('/');
  const dirs = [];
  for (let i = 1; i < parts.length; i += 1) {
    dirs.push(parts.slice(0, i).join('/'));
  }
  return dirs;
}

const basename = (relPath) => relPath.split('/').at(-1);

function globListMatches(globs, relPath) {
  return globs.some((glob) => matchGlob(glob, relPath));
}

function forbiddenDirName(rule, name) {
  return rule.forbid?.dirs?.includes(name) === true;
}

function dirViolationKind(rule, dir) {
  const name = basename(dir);
  if (forbiddenDirName(rule, name)) return 'forbid-dir';
  if (rule.dirName && !rule.dirName.test(name)) return 'dir-name';
  if (!globListMatches(rule.dirs, dir)) return 'dir';
  return null;
}

function dirViolation(rule, dir) {
  const kind = dirViolationKind(rule, dir);
  return kind ? [{ kind, path: dir }] : [];
}

function fileViolation(rule, file) {
  const name = basename(file);
  if (rule.forbid?.files?.includes(name)) {
    return [{ kind: 'forbid-file', path: file }];
  }
  if (!globListMatches(rule.files, file)) {
    return [{ kind: 'file', path: file }];
  }
  return [];
}

// Pure checker: `files` are workspace-relative tracked paths. Returns
// violations sorted by path for deterministic output.
export function checkWorkspace(rule, files) {
  const dirs = new Set(files.flatMap(ancestorDirs));
  return [
    ...[...dirs].toSorted().flatMap((dir) => dirViolation(rule, dir)),
    ...[...files].toSorted().flatMap((file) => fileViolation(rule, file)),
  ];
}

export async function loadTreeRules(root) {
  const dir = path.join(root, RULES_DIR);
  // No tree-rules directory means the repo declares no tree policy - the
  // gate skips cleanly instead of crashing on consumer-only layouts.
  if (!existsSync(dir)) return [];
  const names = readdirSync(dir)
    .filter((name) => name.endsWith('.mjs') && !name.endsWith('.spec.mjs'))
    .toSorted();
  const rules = [];
  for (const name of names) {
    const mod = await import(pathToFileURL(path.join(dir, name)).href);
    rules.push(mod.default);
  }
  return rules;
}

export function partitionFiles(tracked, rules) {
  const claims = new Map(rules.map((rule) => [rule.workspace, []]));
  const scoped = rules.filter((rule) => rule.workspace !== '$root');
  for (const file of tracked) {
    const owner = scoped.find((rule) => file.startsWith(`${rule.workspace}/`));
    const workspace = owner ? owner.workspace : '$root';
    claims
      .get(workspace)
      ?.push(owner ? file.slice(owner.workspace.length + 1) : file);
  }
  return claims;
}

function gitTrackedFiles(root) {
  return execFileSync('git', ['ls-files'], {
    cwd: root,
    encoding: 'utf8',
    env: gitEnv(),
  })
    .split(/\r?\n/)
    .filter(Boolean);
}

function hintGlobs(globs) {
  const shown = globs.slice(0, MAX_HINT_PATTERNS);
  const more = globs.length - shown.length;
  return `${shown.join(', ')}${more > 0 ? `, +${more} more` : ''}`;
}

function printViolations(rules, violations) {
  const byWorkspace = new Map();
  for (const v of violations) {
    if (!byWorkspace.has(v.workspace)) byWorkspace.set(v.workspace, []);
    byWorkspace.get(v.workspace).push(v);
  }
  for (const [workspace, list] of byWorkspace) {
    const rule = rules.find((r) => r.workspace === workspace);
    log.error(`${workspace}:`);
    for (const v of list) {
      log.error(`  ${v.path} (${v.kind})`);
    }
    log.error(`  allowed dirs:  ${hintGlobs(rule.dirs)}`);
    log.error(`  allowed files: ${hintGlobs(rule.files)}`);
  }
}

export async function runTreeCheck(root) {
  const rules = await loadTreeRules(root);
  const claims = partitionFiles(gitTrackedFiles(root), rules);
  const violations = [];
  let fileCount = 0;
  for (const rule of rules) {
    const files = claims.get(rule.workspace) ?? [];
    fileCount += files.length;
    for (const v of checkWorkspace(rule, files)) {
      violations.push({ workspace: rule.workspace, ...v });
    }
  }
  return { rules, violations, fileCount };
}

async function main() {
  const root = resolveRootArg();
  const { rules, violations, fileCount } = await runTreeCheck(root);
  if (violations.length > 0) {
    printViolations(rules, violations);
    log.error(
      `${violations.length} tree violation(s). Rules live in ` +
        `${RULES_DIR}/<workspace>.mjs - update the rule module (or move the ` +
        `file) rather than bypassing the gate.`,
    );
    process.exit(1);
  }
  log.info(`Tree check OK (${fileCount} files, ${rules.length} workspaces).`);
}

const SCRIPT_URL = new URL(import.meta.url).href;
if (invokedAsScript(SCRIPT_URL)) await main();
