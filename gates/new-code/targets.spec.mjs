// Tests for checkNewCodeTargets.mjs / checkNewCodeAssertions.mjs - run with
// `node --test scripts/checkNewCodeTargets.spec.mjs`.
import assert from 'node:assert/strict';
import test from 'node:test';
import { makeTmpRoot } from '../spec-helpers.mjs';
import { fileHasRealAssertion } from './assertions.mjs';
import {
  coveringTests,
  expectedTestsFor,
  isPureReexportBarrel,
  isPureTypeModule,
  isTargetFile,
  isTargetFileCore,
  workspaceSourceRoot,
} from './targets.mjs';

const JOBS_TS = 'apps/job-tracker/src/services/api/jobs.ts';
const EXPORT_X = 'export const x = 1;\n';

const REAL_SPEC =
  "import { test } from 'node:test';\n" +
  "import assert from 'node:assert/strict';\n" +
  "test('works', () => {\n" +
  '  assert.equal(1, 1);\n' +
  '});\n';

const STUB_SPEC =
  "import { test } from 'node:test';\n" +
  "test('works', () => {\n" +
  '  // no assertion here\n' +
  '});\n';

test('src target maps to sibling and same-stem specs in its workspace', () => {
  const target = 'apps/job-tracker/src/features/jobs/jobCard.tsx';
  const changed = new Set([
    target,
    'apps/job-tracker/src/features/jobs/jobCard.spec.tsx',
    'apps/job-tracker/src/other/unrelated.spec.ts',
    'packages/ui/components/jobCard.spec.ts',
  ]);
  assert.deepEqual(coveringTests(target, changed), [
    'apps/job-tracker/src/features/jobs/jobCard.spec.tsx',
  ]);
});

test('src mapping falls back to same-stem spec anywhere in the src tree', () => {
  const target = JOBS_TS;
  const changed = new Set([target, 'apps/job-tracker/src/mocks/jobs.spec.ts']);
  assert.deepEqual(coveringTests(target, changed), [
    'apps/job-tracker/src/mocks/jobs.spec.ts',
  ]);
});

test('src mapping ignores other stems, workspaces, and non-test files', () => {
  const target = JOBS_TS;
  const changed = new Set([
    target,
    'apps/job-tracker/src/services/api/jobsHelper.spec.ts',
    'apps/job-tracker/src/services/api/jobs.test.ts.snap',
    'packages/ui/jobs.spec.ts',
    'apps/job-tracker/e2e/jobs.spec.ts',
    JOBS_TS,
  ]);
  assert.deepEqual(coveringTests(target, changed), []);
});

test('packages scope to the package root, not a src/ dir', () => {
  const target = 'packages/ui/components/Button.tsx';
  assert.equal(workspaceSourceRoot(target), 'packages/ui/');
  const changed = new Set([target, 'packages/ui/components/Button.spec.tsx']);
  assert.deepEqual(coveringTests(target, changed), [
    'packages/ui/components/Button.spec.tsx',
  ]);
});

test('scripts map to <name>.spec.mjs by convention', () => {
  const target = 'scripts/check-foo.mjs';
  const changed = new Set([target, 'scripts/check-foo.spec.mjs']);
  assert.deepEqual(coveringTests(target, changed), [
    'scripts/check-foo.spec.mjs',
  ]);
});

test('scripts fall back to any top-level spec containing the name', () => {
  const target = 'scripts/check-foo.mjs';
  const changed = new Set([target, 'scripts/other-check-foo.spec.mjs']);
  assert.deepEqual(coveringTests(target, changed), [
    'scripts/other-check-foo.spec.mjs',
  ]);
  const nested = new Set([target, 'scripts/sub/check-foo.spec.mjs']);
  assert.deepEqual(coveringTests(target, nested), []);
});

test('target classification: src, scripts, and exemptions', () => {
  const root = makeTmpRoot('nt-classify-', {
    'packages/demo/index.ts':
      "export { a } from './a';\nexport type { B } from './b';\n",
    'packages/demo/logic.ts': EXPORT_X,
  });
  assert.equal(isTargetFile('apps/x/src/foo/bar.ts', root), true);
  assert.equal(isTargetFile('apps/x/src/foo/bar.spec.ts', root), false);
  assert.equal(isTargetFile('apps/x/src/foo/bar.d.ts', root), false);
  assert.equal(isTargetFile('apps/x/e2e/foo.ts', root), false);
  assert.equal(isTargetFile('apps/x/src/vite.config.ts', root), false);
  assert.equal(isTargetFile('scripts/check-x.mjs', root), true);
  assert.equal(isTargetFile('scripts/check-x.spec.mjs', root), false);
  assert.equal(isTargetFile('packages/demo/logic.ts', root), true);
  // Pure re-export barrels are exempt; modules with real code are not.
  assert.equal(isTargetFile('packages/demo/index.ts', root), false);
  assert.equal(isPureReexportBarrel(`${root}/packages/demo/index.ts`), true);
  assert.equal(isPureReexportBarrel(`${root}/packages/demo/logic.ts`), false);
});

test('standards-sync managed files are not targets', () => {
  const root = makeTmpRoot('nt-vendored-', {
    '.standards-sync.json': JSON.stringify({
      version: 1,
      files: {
        'scripts/check-x.mjs': 'a'.repeat(64),
        'apps/x/src/vendored.ts': 'b'.repeat(64),
      },
    }),
    'scripts/check-x.mjs': EXPORT_X,
    'apps/x/src/vendored.ts': EXPORT_X,
  });
  assert.equal(isTargetFile('scripts/check-x.mjs', root), false);
  assert.equal(isTargetFile('apps/x/src/vendored.ts', root), false);
  assert.equal(isTargetFileCore('scripts/check-x.mjs', root), false);
  // Consumer-owned files beside them still classify normally.
  assert.equal(isTargetFile('scripts/check-y.mjs', root), true);
  assert.equal(isTargetFile('apps/x/src/own.ts', root), true);
});

test('missing or malformed lockfile exempts nothing', () => {
  const root = makeTmpRoot('nt-nolock-', {
    '.standards-sync.json': '{not json',
  });
  assert.equal(isTargetFile('scripts/check-x.mjs', root), true);
});

test('fileHasRealAssertion rejects stub specs and accepts real ones', () => {
  const root = makeTmpRoot('nt-assert-', {
    'real.spec.ts': REAL_SPEC,
    'stub.spec.ts': STUB_SPEC,
    'jest.spec.tsx':
      'test("renders", () => {\n' +
      '  expect(screen.getByText("hi")).toBeTruthy();\n' +
      '});\n',
    'describe-only.spec.ts':
      "describe('suite', () => {\n" +
      "  it('works', () => {\n" +
      '    assert.strictEqual(1, 1);\n' +
      '  });\n' +
      '});\n',
    'no-tests.ts': EXPORT_X,
  });
  assert.equal(fileHasRealAssertion(`${root}/real.spec.ts`), true);
  assert.equal(fileHasRealAssertion(`${root}/stub.spec.ts`), false);
  assert.equal(fileHasRealAssertion(`${root}/jest.spec.tsx`), true);
  assert.equal(fileHasRealAssertion(`${root}/describe-only.spec.ts`), true);
  assert.equal(fileHasRealAssertion(`${root}/no-tests.ts`), false);
});

test('expectedTestsFor documents the mapping for FAIL output', () => {
  assert.deepEqual(expectedTestsFor('scripts/check-x.mjs'), [
    'scripts/check-x.spec.mjs',
    'or any scripts/*.spec.mjs containing "check-x"',
  ]);
  const srcExpected = expectedTestsFor('apps/x/src/a/b.ts');
  assert.equal(srcExpected.length, 2);
  assert.match(srcExpected[0], /b\.test\.ts\(x\)\/\.spec\.ts\(x\)/);
});

test('isPureTypeModule accepts import type and rejects value imports', () => {
  const root = makeTmpRoot('nt-puretype-', {
    'types/a.ts': 'export const a = 1;\n',
    'types/mixed.ts':
      "import type { A } from './a';\nexport interface B {\n  x: string;\n}\n",
    'types/value.ts':
      "import { a } from './a';\nexport interface B {\n  x: string;\n}\nexport const use = a;\n",
  });
  assert.equal(isPureTypeModule(`${root}/types/mixed.ts`), true);
  assert.equal(isPureTypeModule(`${root}/types/value.ts`), false);
});
