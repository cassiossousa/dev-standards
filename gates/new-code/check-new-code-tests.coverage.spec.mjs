// Coverage-mechanics tests for scripts/new-code/check-new-code-tests.mjs:
// import reachability, the no-test tripwire, --staged mode, and stem
// fallback. Split from check-new-code-tests.spec.mjs for the file-size
// lint budget; fixtures live in ./fixtures.mjs.
import assert from 'node:assert/strict';
import test from 'node:test';
import { git, runScript, writeTree } from '../spec-helpers.mjs';
import {
  EXPORT_V1,
  EXPORT_W,
  EXPORT_X,
  IMPORTING_SPEC,
  makeRepo,
  REAL_SPEC,
  SCRIPT,
  STUB_SPEC,
} from './fixtures.mjs';

test('import coverage: an unchanged spec that imports the target counts', () => {
  const touchedSpec = `${IMPORTING_SPEC}// touched in this change\n`;
  const root = makeRepo(
    {
      'apps/demo/src/lib/impl.ts': EXPORT_X,
      'apps/demo/src/lib/coverage.spec.ts': IMPORTING_SPEC,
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
  const root = makeRepo(
    {
      'apps/demo/src/lib/impl.ts': EXPORT_X,
      'apps/demo/src/lib/coverage.spec.ts': IMPORTING_SPEC,
    },
    { 'apps/demo/src/lib/impl.ts': EXPORT_W },
  );
  const result = runScript(root, SCRIPT);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no test file with a real assertion/);
});

test('tripwire: only a real, relevant spec satisfies the floor', () => {
  const cases = [
    {
      label: 'stub spec',
      spec: { 'apps/demo/src/feature/widget.spec.ts': STUB_SPEC },
      tripwireFails: true,
    },
    {
      label: 'unrelated spec',
      spec: { 'apps/demo/src/other/notes.spec.ts': REAL_SPEC },
      tripwireFails: false,
    },
  ];
  for (const { label, spec, tripwireFails } of cases) {
    const root = makeRepo(
      { 'apps/demo/src/index.ts': EXPORT_V1 },
      { 'apps/demo/src/feature/widget.ts': EXPORT_W, ...spec },
    );
    const result = runScript(root, SCRIPT);
    assert.equal(result.status, 1, label);
    if (tripwireFails) {
      assert.match(result.stderr, /no test file with a real assertion/, label);
    } else {
      // The tripwire passes (a real spec is in the diff) but per-target
      // mapping still fails: notes.spec.ts neither stem-matches nor
      // imports widget.ts.
      assert.doesNotMatch(
        result.stderr,
        /no test file with a real assertion/,
        label,
      );
      assert.match(result.stderr, /widget\.ts has no covering test/, label);
    }
  }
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
