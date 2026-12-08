// Tests for scripts/new-code/check-new-code-tests.mjs - run with `node --test scripts/new-code/check-new-code-tests.spec.mjs` (or npm run check-scripts).
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  commitAll,
  git,
  makeTmpRoot,
  runScript,
  writeTree,
} from '../spec-helpers.mjs';

const SCRIPT = 'scripts/new-code/check-new-code-tests.mjs';
const EXPORT_X = 'export const x = 1;\n';
const EXPORT_V1 = 'export const v1 = 1;\n';
const EXPORT_W = 'export const w = 1;\n';

// origin/main is v1 and HEAD is v2; later writes test the working-tree diff.
function makeRepo(v1Files, v2Files = {}) {
  const root = makeTmpRoot('new-code-tests-', v1Files);
  git(root, ['init', '-qb', 'main']);
  commitAll(root, 'v1');
  git(root, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  writeTree(root, v2Files);
  commitAll(root, 'v2');
  return root;
}

const SPEC_TEST_IMPORT = "import { test } from 'node:test';\n";
const SPEC_TEST_OPEN = "test('works', () => {\n";

const REAL_SPEC =
  SPEC_TEST_IMPORT +
  "import assert from 'node:assert/strict';\n" +
  SPEC_TEST_OPEN +
  '  assert.equal(1, 1);\n' +
  '});\n';

const STUB_SPEC = `${SPEC_TEST_IMPORT}${SPEC_TEST_OPEN}  // no assertion here\n});\n`;

test('gate passes when a committed src change lands with its spec', () => {
  const root = makeRepo(
    { 'apps/demo/src/index.ts': EXPORT_V1 },
    {
      'apps/demo/src/feature/widget.ts': EXPORT_W,
      'apps/demo/src/feature/widget.spec.ts': REAL_SPEC,
    },
  );
  const result = runScript(root, SCRIPT);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /1 target file\(s\) covered/);
});

test('gate fails when a committed src change has no test', () => {
  const root = makeRepo(
    { 'apps/demo/src/index.ts': EXPORT_V1 },
    { 'apps/demo/src/feature/widget.ts': EXPORT_W },
  );
  const result = runScript(root, SCRIPT);
  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    /apps\/demo\/src\/feature\/widget\.ts has no covering test/,
  );
  assert.match(result.stderr, /expected:/);
});

test('gate rejects a stub spec that asserts nothing', () => {
  const root = makeRepo(
    { 'apps/demo/src/index.ts': EXPORT_V1 },
    {
      'apps/demo/src/feature/widget.ts': EXPORT_W,
      'apps/demo/src/feature/widget.spec.ts': STUB_SPEC,
    },
  );
  const result = runScript(root, SCRIPT);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /widget\.ts has no covering test/);
});

test('gate enforces the scripts/<name>.spec.mjs convention', () => {
  const root = makeRepo(
    { 'scripts/existing.mjs': EXPORT_V1 },
    { 'scripts/check-gate.mjs': 'export const g = 1;\n' },
  );
  const missing = runScript(root, SCRIPT);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /check-gate\.mjs/);

  writeTree(root, { 'scripts/check-gate.spec.mjs': REAL_SPEC });
  commitAll(root, 'add spec');
  // The spec commit is unpushed vs origin/main, so both files are in diff.
  const covered = runScript(root, SCRIPT);
  assert.equal(covered.status, 0, covered.stderr);
});

test('gate exempts pure re-export package barrels', () => {
  const root = makeRepo(
    { 'packages/demo/logic.ts': EXPORT_V1 },
    {
      'packages/demo/index.ts':
        "export { x } from './logic';\nexport type { Y } from './types';\n",
    },
  );
  const result = runScript(root, SCRIPT);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /0 target file\(s\) covered/);
});

test('allowlist accepts a justified entry and fails on empty reason', () => {
  const files = {
    'apps/demo/src/feature/widget.ts': EXPORT_W,
  };
  const v1 = { 'apps/demo/src/index.ts': EXPORT_V1 };
  const okRoot = makeRepo(v1, files);
  writeTree(okRoot, {
    '.regression-gate-allowlist.json': JSON.stringify([
      {
        path: 'apps/demo/src/feature/',
        reason: 'generated wrapper, logic tested upstream',
      },
    ]),
  });
  const ok = runScript(okRoot, SCRIPT);
  assert.equal(ok.status, 0, ok.stderr);

  const badRoot = makeRepo(v1, files);
  writeTree(badRoot, {
    '.regression-gate-allowlist.json': JSON.stringify([
      { path: 'apps/demo/src/feature/widget.ts', reason: '   ' },
    ]),
  });
  const bad = runScript(badRoot, SCRIPT);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /non-empty "path" and "reason"/);
});

test('diff-coverage-scoped entry does not exempt test-mapping', () => {
  const target = 'apps/demo/src/test/TestUtils.tsx';
  const root = makeRepo(
    { 'apps/demo/src/index.ts': EXPORT_V1 },
    { [target]: EXPORT_W },
  );
  writeTree(root, {
    '.regression-gate-allowlist.json': JSON.stringify([
      {
        path: target,
        reason: 'no diff-coverage artifact can include this helper',
        scope: 'diff-coverage',
      },
    ]),
  });

  const result = runScript(root, SCRIPT);
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes(`${target} has no covering test`));
});

test('stale allowlist entries warn but do not fail', () => {
  const root = makeRepo(
    { 'apps/demo/src/index.ts': EXPORT_V1 },
    {
      'apps/demo/src/feature/widget.ts': EXPORT_W,
      'apps/demo/src/feature/widget.spec.ts': REAL_SPEC,
    },
  );
  writeTree(root, {
    '.regression-gate-allowlist.json': JSON.stringify([
      { path: 'scripts/long-gone.mjs', reason: 'historical entry' },
    ]),
  });
  const result = runScript(root, SCRIPT);
  assert.equal(result.status, 0, result.stderr);
});

test('gate skips cleanly when no base ref exists', () => {
  const root = makeTmpRoot('nt-nobase-', {
    'apps/demo/src/foo.ts': EXPORT_X,
  });
  const result = runScript(root, SCRIPT);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /no base ref/);
});

test('untracked files count toward the changed set', () => {
  const root = makeRepo({ 'apps/demo/src/index.ts': EXPORT_V1 });
  writeTree(root, {
    'apps/demo/src/newThing.ts': 'export const n = 1;\n',
    'apps/demo/src/newThing.spec.ts': REAL_SPEC,
  });
  const result = runScript(root, SCRIPT);
  assert.equal(result.status, 0, result.stderr);

  const bare = makeRepo({ 'apps/demo/src/index.ts': EXPORT_V1 });
  writeTree(bare, { 'apps/demo/src/lonely.ts': 'export const l = 1;\n' });
  const failing = runScript(bare, SCRIPT);
  assert.equal(failing.status, 1);
  assert.match(failing.stderr, /lonely\.ts/);
});

test('import coverage: an unchanged spec that imports the target counts', () => {
  const importingSpec =
    SPEC_TEST_IMPORT +
    "import assert from 'node:assert/strict';\n" +
    "import { x } from './impl';\n" +
    SPEC_TEST_OPEN +
    '  assert.equal(x, 1);\n' +
    '});\n';
  const touchedSpec = `${importingSpec}// touched in this change\n`;
  const root = makeRepo(
    {
      'apps/demo/src/lib/impl.ts': EXPORT_X,
      'apps/demo/src/lib/coverage.spec.ts': importingSpec,
    },
    {
      'apps/demo/src/lib/impl.ts': EXPORT_W,
      // Non-stem spec name: only import reachability can cover impl.ts.
      'apps/demo/src/lib/coverage.spec.ts': touchedSpec,
    },
  );
  const result = runScript(root, SCRIPT);
  assert.equal(result.status, 0, result.stderr);
});

test('tripwire: a target change with no test file in the diff fails', () => {
  // impl.ts is covered on disk by an unchanged spec via import reachability,
  // but the diff itself stages no test - the tripwire must still fail.
  const importingSpec =
    SPEC_TEST_IMPORT +
    "import assert from 'node:assert/strict';\n" +
    "import { x } from './impl';\n" +
    SPEC_TEST_OPEN +
    '  assert.equal(x, 1);\n' +
    '});\n';
  const root = makeRepo(
    {
      'apps/demo/src/lib/impl.ts': EXPORT_X,
      'apps/demo/src/lib/coverage.spec.ts': importingSpec,
    },
    { 'apps/demo/src/lib/impl.ts': EXPORT_W },
  );
  const result = runScript(root, SCRIPT);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no test file with a real assertion/);
});

test('tripwire: a stub spec in the diff does not satisfy the floor', () => {
  const root = makeRepo(
    { 'apps/demo/src/index.ts': EXPORT_V1 },
    {
      'apps/demo/src/feature/widget.ts': EXPORT_W,
      'apps/demo/src/feature/widget.spec.ts': STUB_SPEC,
    },
  );
  const result = runScript(root, SCRIPT);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no test file with a real assertion/);
});

test('tripwire: an unrelated real spec unblocks the floor only', () => {
  const root = makeRepo(
    { 'apps/demo/src/index.ts': EXPORT_V1 },
    {
      'apps/demo/src/feature/widget.ts': EXPORT_W,
      'apps/demo/src/other/notes.spec.ts': REAL_SPEC,
    },
  );
  const result = runScript(root, SCRIPT);
  assert.equal(result.status, 1);
  // The tripwire passes (a real spec is in the diff) but per-target
  // mapping still fails: notes.spec.ts neither stem-matches nor imports
  // widget.ts.
  assert.doesNotMatch(result.stderr, /no test file with a real assertion/);
  assert.match(result.stderr, /widget\.ts has no covering test/);
});

test('--staged judges only the staged set', () => {
  const root = makeRepo({ 'apps/demo/src/index.ts': EXPORT_V1 });
  writeTree(root, {
    'apps/demo/src/feature/widget.ts': EXPORT_W,
    'apps/demo/src/feature/widget.spec.ts': REAL_SPEC,
  });
  // Stage the source file only: the unstaged spec must not count.
  git(root, ['add', 'apps/demo/src/feature/widget.ts']);
  const partial = runScript(root, SCRIPT, ['--staged']);
  assert.equal(partial.status, 1);
  assert.match(partial.stderr, /no test file with a real assertion/);

  git(root, ['add', 'apps/demo/src/feature/widget.spec.ts']);
  const full = runScript(root, SCRIPT, ['--staged']);
  assert.equal(full.status, 0, full.stderr);
});

test('--staged passes on an empty index', () => {
  const root = makeRepo({ 'apps/demo/src/index.ts': EXPORT_V1 });
  const result = runScript(root, SCRIPT, ['--staged']);
  assert.equal(result.status, 0, result.stderr);
});

test('a same-stem spec in another dir still covers via the stem fallback', () => {
  const root = makeRepo(
    { 'apps/demo/src/index.ts': EXPORT_V1 },
    {
      'apps/demo/src/feature/widget.ts': EXPORT_W,
      'apps/demo/src/other/widget.spec.ts': REAL_SPEC,
    },
  );
  // A real same-stem spec is a valid fallback without an import.
  const result = runScript(root, SCRIPT);
  assert.equal(result.status, 0, result.stderr);
});
test('pure type modules are exempt targets', () => {
  const root = makeRepo(
    { 'apps/demo/src/index.ts': EXPORT_V1 },
    {
      'apps/demo/src/types.ts':
        'export interface Foo {\n  a: string;\n}\nexport type Bar = Foo;\n',
    },
  );
  assert.equal(runScript(root, SCRIPT).status, 0);
});
