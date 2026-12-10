// Tests for scripts/new-code/check-new-code-tests.mjs - run with `node --test scripts/new-code/check-new-code-tests.spec.mjs` (or npm run check-scripts).
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  commitAll,
  makeTmpRoot,
  runScript,
  writeTree,
} from '../spec-helpers.mjs';
import {
  EXPORT_V1,
  EXPORT_W,
  EXPORT_X,
  makeRepo,
  REAL_SPEC,
  SCRIPT,
  STUB_SPEC,
} from './fixtures.mjs';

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
        category: 'covered-elsewhere',
      },
    ]),
  });
  const ok = runScript(okRoot, SCRIPT);
  assert.equal(ok.status, 0, ok.stderr);

  const badRoot = makeRepo(v1, files);
  writeTree(badRoot, {
    '.regression-gate-allowlist.json': JSON.stringify([
      {
        path: 'apps/demo/src/feature/widget.ts',
        reason: '   ',
        category: 'covered-elsewhere',
      },
    ]),
  });
  const bad = runScript(badRoot, SCRIPT);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /non-empty "path", "reason", and "category"/);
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
        category: 'covered-elsewhere',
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
      {
        path: 'scripts/long-gone.mjs',
        reason: 'historical entry',
        category: 'covered-elsewhere',
      },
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
