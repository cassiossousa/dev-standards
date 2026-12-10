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
// "reason": "<non-empty>", "category": "<see ALLOWLIST_CATEGORIES>",
// "scope": "test-mapping" | "diff-coverage"}.
// Scope is optional and unscoped entries apply to both gates. Entries
// matching no target in this diff are warn-only; malformed entries fail.
// Category proofs are enforced by check-regression-allowlist.mjs - the
// single deterministic gate for this allowlist category.
//
// Deterministic: git + filesystem + TS AST only, sorted output, arg-array
// spawn (no shell), explicit exit codes. node builtins + `typescript`
// (root devDependency) - no new deps.
import path from 'node:path';
import { createLogger } from '../logger.mjs';
import { resolveRootArg } from '../repo-root.mjs';
import { argValue, invokedAsScript } from '../script-cli.mjs';
import { evaluateChangeSet } from './evaluate.mjs';

// Back-compat re-exports: check-diff-coverage.mjs / diff-coverage-diff.mjs
// import git plumbing from this module.
export { git, resolveBase } from './changed-files.mjs';

const log = createLogger('check-new-code-tests');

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

export function run(root, { baseRef, allowlist, staged } = {}) {
  const result = evaluateChangeSet(root, { baseRef, allowlist, staged });
  if (result === null) {
    log.info(
      'check-new-code-tests: no base ref (origin/main, origin/HEAD, main) - skipping.',
    );
    return 0;
  }
  warnStaleEntries(result.staleEntries);
  if (result.failures.length > 0) {
    reportFailures(result.failures);
    return 1;
  }
  log.info(
    `${result.targetCount} target file(s) covered, ${result.staleEntries.length} stale allowlist warn(s) (${result.changedCount} changed file(s) vs ${result.baseLabel})`,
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
