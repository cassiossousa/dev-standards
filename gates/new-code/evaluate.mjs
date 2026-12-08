// Change-set evaluation for check-new-code-tests.mjs: resolves the changed
// files, classifies targets, and scores coverage. Split out so the gate
// module stays under the file-size lint budget.
import path from 'node:path';
import {
  collectChangedFiles,
  collectStagedFiles,
  resolveBase,
} from './changed-files.mjs';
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

export function staleAllowlistEntries(entries, targets) {
  return entries.filter(
    (entry) =>
      allowlistEntryAppliesTo(entry, 'test-mapping') &&
      !targets.some((target) => allowlistMatches(target, entry.path)),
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

function collectGateFailures(ctx) {
  const tripwire = tripwireFailure(
    ctx.targets,
    ctx.entries,
    ctx.changed,
    ctx.hasAssertion,
  );
  return [
    ...(tripwire === null ? [] : [tripwire]),
    ...collectTargetFailures(ctx),
  ];
}

// Resolve the changed set, then score it. Returns null when no base ref
// exists (fresh clone / detached history) - the gate skips cleanly.
export function evaluateChangeSet(root, { baseRef, allowlist, staged }) {
  let changed;
  let baseLabel;
  if (staged) {
    changed = collectStagedFiles(root);
    baseLabel = 'staged';
  } else {
    const base = resolveBase(root, baseRef);
    if (!base) return null;
    changed = collectChangedFiles(root, base);
    baseLabel = base.slice(0, 12);
  }
  const targets = changed.filter((file) => isTargetFile(file, root));
  const { entries, errors } = parseAllowlist(root, allowlist);
  const hasAssertion = createAssertionChecker(root);
  const ctx = {
    targets,
    entries,
    changed,
    changedSet: new Set(changed),
    hasAssertion,
    importCovered: importCoveredFiles(
      root,
      allSpecFiles(root),
      hasAssertion,
    ),
  };
  return {
    failures: [...errors, ...collectGateFailures(ctx)],
    staleEntries: staleAllowlistEntries(entries, targets),
    changedCount: changed.length,
    targetCount: targets.length,
    baseLabel,
  };
}
