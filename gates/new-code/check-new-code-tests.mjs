#!/usr/bin/env node
// Regression gate: every changed production source file or gate script must
// land with a real test in the SAME diff. A test only counts when it lives
// in the changed set AND its file contains a real assertion (a `test(`/`it(`
// call whose callback invokes `expect(...)`, `assert.*`, or a node:assert
// named import such as `strictEqual`) - a stub spec is test theater and
// fails the gate.
//
// Changed set = `git diff --name-only --diff-filter=ACMR <base>...HEAD`
// (base resolved via merge-base against origin/main, then origin/HEAD,
// then main; `--base REF` overrides) UNION uncommitted `git diff HEAD`
// UNION untracked `git ls-files --others --exclude-standard`.
// `--staged` replaces all of that with `git diff --cached` - the pre-commit
// mode judges exactly what will be committed, nothing else.
//
// TARGETS (repo-relative, after exemptions below):
//   - apps/<app>/src/**/*.{ts,tsx}
//   - packages/<pkg>/**/*.{ts,tsx} - packages have no src/ dir; the whole
//     package tree (minus node_modules/dist/etc.) is the source surface.
//     Pure re-export `index.ts(x)` barrels (every top-level statement is an
//     import or export declaration, checked via the TS AST) are exempt -
//     the ui/i18n barrels are convention.
//   - scripts/**/*.{js,mjs,cjs,ts} - root gate/build/dev scripts.
// Excluded everywhere: *.d.ts, *.test.* / *.spec.*, e2e/, entrypoints/,
// contract/, content/, docs/, *.config.*, lockfiles, *.snap, *.json, *.md,
// *.css, *.html, **/services/api/generated/**.
//
// TEST MAPPING (a target is covered iff >=1 mapped file is in the changed
// set AND has a real assertion, OR any spec file with a real assertion
// transitively imports it - see checkNewCodeImports.mjs):
//   - src target foo/bar.ts(x): any changed *.test.* or *.spec.*.{ts,tsx}
//     under the same workspace source root (apps/<app>/src/ or
//     packages/<pkg>/) whose basename is `<stem>.test.<ext>` /
//     `<stem>.spec.<ext>` - sibling specs and same-stem specs elsewhere in
//     the tree both count.
//   - scripts/<name>.{js,mjs,cjs,ts}: scripts/<name>.spec.mjs, or any
//     top-level scripts/*.spec.mjs whose basename contains <name>.
//   - import coverage (any target): ANY spec file on disk (changed or not)
//     with a real assertion that reaches the target through runtime
//     imports - the spec must actually import the code it claims to cover.
//     Type-only modules (interfaces/type aliases only) are exempt targets:
//     nothing executes, so nothing can cover them.
//
// NO-TEST TRIPWIRE: import reachability lets an unchanged on-disk spec
// satisfy a modified target, so per-target mapping alone cannot catch a
// feature shipped with zero test changes. When the change touches >=1
// non-allowlisted target but contains no test file with a real assertion,
// the gate fails outright - a commit that adds behavior must stage a spec.
//
// Allowlist: `.regression-gate-allowlist.json` at the repo root - a JSON
// array of {"path": "<repo-relative file or prefix ending in '/' >",
// "reason": "<non-empty>", "scope": "test-mapping" | "diff-coverage"}.
// Scope is optional and unscoped entries apply to both gates. Entries
// matching no target in this diff are warn-only; malformed entries fail.
//
// Deterministic: git + filesystem + TS AST only, sorted output, arg-array
// spawn (no shell), explicit exit codes. node builtins + `typescript`
// (root devDependency) - no new deps.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createLogger } from '../logger.mjs';
import { resolveRootArg } from '../repo-root.mjs';
import { argValue, invokedAsScript } from '../script-cli.mjs';
import {
  allowlistEntryAppliesTo,
  allowlistMatches,
  parseAllowlist,
} from './allowlist.mjs';
import { fileHasRealAssertion } from './assertions.mjs';
import { allSpecFiles, importCoveredFiles } from './imports.mjs';
import {
  coveringTests,
  expectedTestsFor,
  isTargetFile,
  isTestFilePath,
} from './targets.mjs';

const log = createLogger('check-new-code-tests');

const BASE_REFS = ['origin/main', 'origin/HEAD', 'main'];

export function git(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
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

export function collectChangedFiles(root, base) {
  const files = new Set();
  const collect = (output) => {
    for (const file of normalizePaths(output, root)) files.add(file);
  };
  collect(
    gitTry(
      ['diff', '--name-only', '--diff-filter=ACMR', `${base}...HEAD`],
      root,
    ),
  );
  collect(gitTry(['diff', '--name-only', '--diff-filter=ACMR', 'HEAD'], root));
  collect(gitTry(['ls-files', '--others', '--exclude-standard'], root));
  return [...files].toSorted();
}

// Pre-commit mode: only what is actually staged for this commit.
export function collectStagedFiles(root) {
  return normalizePaths(
    gitTry(['diff', '--cached', '--name-only', '--diff-filter=ACMR'], root),
    root,
  );
}

function createAssertionChecker(root) {
  const cache = new Map();
  return (rel) => {
    if (!cache.has(rel)) {
      let ok = false;
      try {
        ok = fileHasRealAssertion(path.join(root, rel));
      } catch {
        ok = false;
      }
      cache.set(rel, ok);
    }
    return cache.get(rel);
  };
}

function isAllowlisted(target, entries) {
  return entries.some(
    (entry) =>
      allowlistEntryAppliesTo(entry, 'test-mapping') &&
      allowlistMatches(target, entry.path),
  );
}

function collectTargetFailures(ctx) {
  const failures = [];
  for (const target of ctx.targets) {
    if (isAllowlisted(target, ctx.entries)) continue;
    const proving = coveringTests(target, ctx.changedSet).filter(
      ctx.hasAssertion,
    );
    if (proving.length === 0 && !ctx.importCovered.has(target)) {
      failures.push({
        target,
        expected: expectedTestsFor(target),
      });
    }
  }
  return failures;
}

function staleAllowlistEntries(entries, targets) {
  return entries.filter(
    (entry) =>
      allowlistEntryAppliesTo(entry, 'test-mapping') &&
      !targets.some((target) => allowlistMatches(target, entry.path)),
  );
}

function warnStaleEntries(staleEntries) {
  for (const entry of staleEntries) {
    log.warn(
      `allowlist entry "${entry.path}" matches no target in this diff (reason: ${entry.reason}) - warn-only.`,
    );
  }
}

function reportFailures(failures) {
  for (const failure of failures) {
    if (typeof failure === 'string') {
      log.error(failure);
      continue;
    }
    log.error(`${failure.target} has no covering test in this diff`);
    for (const expected of failure.expected) {
      log.error(`  expected: ${expected}`);
    }
  }
  log.error(
    'Add the test in the same change, or record a justified .regression-gate-allowlist.json entry.',
  );
}

// Commit-level floor: a change that touches targets must also change a
// test file. Per-target mapping below can be satisfied by an unchanged
// on-disk spec via import reachability; this tripwire cannot.
function tripwireFailure(targets, entries, changed, hasAssertion) {
  const required = targets.filter((target) => !isAllowlisted(target, entries));
  if (required.length === 0) return null;
  const hasTest = changed.some(
    (file) => isTestFilePath(file) && hasAssertion(file),
  );
  if (hasTest) return null;
  return (
    `change touches ${required.length} target file(s) but contains no ` +
    'test file with a real assertion - stage a *.test.*/.spec.* spec ' +
    'asserting the new behavior in the same commit'
  );
}

export function run(
  root,
  { baseRef = null, allowlist = null, staged = false } = {},
) {
  let changed;
  let baseLabel;
  if (staged) {
    changed = collectStagedFiles(root);
    baseLabel = 'staged';
  } else {
    const base = resolveBase(root, baseRef);
    if (!base) {
      log.info(
        'check-new-code-tests: no base ref (origin/main, origin/HEAD, main) - skipping.',
      );
      return 0;
    }
    changed = collectChangedFiles(root, base);
    baseLabel = base.slice(0, 12);
  }
  const changedSet = new Set(changed);
  const targets = changed.filter((file) => isTargetFile(file, root));
  const { entries, errors } = parseAllowlist(root, allowlist);
  const hasAssertion = createAssertionChecker(root);
  const importCovered = importCoveredFiles(
    root,
    allSpecFiles(root),
    hasAssertion,
  );

  const tripwire = tripwireFailure(targets, entries, changed, hasAssertion);
  const failures = [
    ...errors,
    ...(tripwire === null ? [] : [tripwire]),
    ...collectTargetFailures({
      targets,
      changedSet,
      entries,
      hasAssertion,
      importCovered,
    }),
  ];
  const staleEntries = staleAllowlistEntries(entries, targets);
  warnStaleEntries(staleEntries);

  if (failures.length > 0) {
    reportFailures(failures);
    return 1;
  }

  log.info(
    `${targets.length} target file(s) covered, ${staleEntries.length} stale allowlist warn(s) (${changed.length} changed file(s) vs ${baseLabel})`,
  );
  return 0;
}

if (invokedAsScript(import.meta.url)) {
  const allowlistArg = argValue('--allowlist');
  process.exitCode = run(resolveRootArg(), {
    baseRef: argValue('--base'),
    allowlist: allowlistArg ? path.resolve(allowlistArg) : null,
    staged: process.argv.includes('--staged'),
  });
}
