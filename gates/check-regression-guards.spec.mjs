// Tests for scripts/check-regression-guards.mjs - run with
// `node --test scripts/check-regression-guards.spec.mjs`.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  expectGateFail,
  expectGateOk,
  runGateOnTree,
} from './spec-helpers.mjs';

const SCRIPT = 'scripts/check-regression-guards.mjs';
const BASELINE = 'scripts/regression-guards-baseline.txt';

const runGate = (files) => runGateOnTree('regguard-', SCRIPT, files);

test('pass: spec with @regression-guard first-line comment', () => {
  const result = runGate({
    'apps/demo/src/foo.spec.ts':
      '// @regression-guard: foo rejects empty input\nimport { it } from "node:test";\n',
    'apps/demo/src/foo.ts': 'export const foo = 1;\n',
  });
  expectGateOk(result);
  assert.match(result.stdout, /clean/);
});

test('pass: @regression-guard: none - <reason> also satisfies', () => {
  const result = runGate({
    'apps/demo/src/bar.test.tsx':
      '// @regression-guard: none - pure presentational component\nexport {};\n',
  });
  expectGateOk(result);
});

test('falsification: spec without annotation fails', () => {
  const result = runGate({
    'apps/demo/src/foo.spec.ts':
      'import { it } from "node:test";\nit("x", () => {});\n',
  });
  expectGateFail(result, /foo\.spec\.ts/);
});

test('falsification: annotation not on the first line fails', () => {
  const result = runGate({
    'apps/demo/src/foo.spec.ts':
      'import { it } from "node:test";\n// @regression-guard: too late\n',
  });
  expectGateFail(result, /foo\.spec\.ts/);
});

test('falsification: token inside a string is not an annotation', () => {
  const result = runGate({
    'apps/demo/src/foo.spec.ts':
      'const s = "// @regression-guard: fake";\nexport {};\n',
  });
  expectGateFail(result);
});

test('pass: non-spec source files are ignored', () => {
  const result = runGate({
    'apps/demo/src/foo.ts': 'export const foo = 1;\n',
    'apps/demo/src/foo.test.ts.snap': 'not a spec file\n',
  });
  expectGateOk(result);
});

test('pass: .spec.mjs and .test.mts variants are scanned', () => {
  const annotated = '// @regression-guard: x\nexport {};\n';
  const result = runGate({
    'scripts/local-helper.spec.mjs': annotated,
    'packages/ui/src/x.test.mts': annotated,
  });
  expectGateOk(result);
});

test('falsification: unannotated .spec.mjs under scripts/ fails', () => {
  const result = runGate({
    'scripts/local-helper.spec.mjs': 'export {};\n',
  });
  expectGateFail(result, /local-helper\.spec\.mjs/);
});

test('pass: baseline entry allows a missing annotation', () => {
  const result = runGate({
    'apps/demo/src/legacy.spec.ts': 'export {};\n',
    [BASELINE]: 'apps/demo/src/legacy.spec.ts=1\n',
  });
  expectGateOk(result);
});

test('falsification: new spec file not in baseline fails', () => {
  const result = runGate({
    'apps/demo/src/new.spec.ts': 'export {};\n',
    'apps/demo/src/legacy.spec.ts': 'export {};\n',
    [BASELINE]: 'apps/demo/src/legacy.spec.ts=1\n',
  });
  expectGateFail(result, /new\.spec\.ts/);
  assert.doesNotMatch(result.stderr, /legacy\.spec\.ts/);
});

test('pass: annotated file drops out of baseline with shrink note', () => {
  const result = runGate({
    'apps/demo/src/fixed.spec.ts':
      '// @regression-guard: now declared\nexport {};\n',
    [BASELINE]: 'apps/demo/src/fixed.spec.ts=1\n',
  });
  expectGateOk(result, /shrink the baseline/);
});

test('pass: vendored spec files are exempt via .standards-sync.json', () => {
  const result = runGate({
    'scripts/check-ascii.spec.mjs': 'export {};\n',
    '.standards-sync.json': JSON.stringify({
      files: { 'scripts/check-ascii.spec.mjs': { sha256: 'x' } },
    }),
  });
  expectGateOk(result);
});

test('falsification: lockfile entry for a different path does not exempt', () => {
  const result = runGate({
    'scripts/local.spec.mjs': 'export {};\n',
    '.standards-sync.json': JSON.stringify({
      files: { 'scripts/other.spec.mjs': { sha256: 'x' } },
    }),
  });
  expectGateFail(result, /local\.spec\.mjs/);
});
