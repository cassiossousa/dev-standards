// Tests for scripts/check-ascii.mjs - run with
// `node --test scripts/check-ascii.spec.mjs`.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  expectGateFail,
  expectGateOk,
  runGateOnTree,
} from './spec-helpers.mjs';

const SCRIPT = 'scripts/check-ascii.mjs';
const EM_DASH = '—';
const ARROW = '→';
const ELLIPSIS = '…';

const runGate = (files) => runGateOnTree('ascii-', SCRIPT, files);

test('pass: clean ASCII source tree', () => {
  const result = runGate({
    'apps/demo/src/index.ts': 'export const x = "plain ascii - ok";\n',
    'packages/ui/src/Button.tsx': 'export const y = 1;\n',
  });
  expectGateOk(result);
  assert.match(result.stdout, /clean/);
});

test('pass: non-ASCII letters are allowed (accents)', () => {
  const result = runGate({
    'apps/demo/src/i18n.ts': 'export const s = "configuracao e acentuacao";\n',
  });
  expectGateOk(result);
});

test('falsification: em dash fails with file:line and codepoint', () => {
  const result = runGate({
    'apps/demo/src/index.ts': `export const s = "a${EM_DASH}b";\n`,
  });
  expectGateFail(result, /index\.ts count=1/);
  assert.match(result.stderr, /index\.ts:1:20 U\+2014/);
});

test('falsification: arrow and ellipsis each count', () => {
  const result = runGate({
    'apps/demo/src/index.ts': `// a ${ARROW} b\nexport const s = "wait${ELLIPSIS}";\n`,
  });
  expectGateFail(result, /index\.ts count=2/);
});

test('falsification: emoji fails', () => {
  const result = runGate({
    'apps/demo/src/index.tsx':
      'export const el = <span>{"hi \u{1F44D}"}</span>;\n',
  });
  expectGateFail(result);
});

test('pass: file at baseline count is accepted', () => {
  const result = runGate({
    'apps/demo/src/index.ts': `export const s = "a${EM_DASH}b";\n`,
    'scripts/ascii-baseline.txt': 'apps/demo/src/index.ts=1\n',
  });
  expectGateOk(result);
});

test('falsification: count above baseline fails', () => {
  const result = runGate({
    'apps/demo/src/index.ts': `export const s = "a${EM_DASH}b${ARROW}c";\n`,
    'scripts/ascii-baseline.txt': 'apps/demo/src/index.ts=1\n',
  });
  expectGateFail(result, /count=2 \(baseline 1\)/);
});

test('pass: count below baseline warns to shrink but exits 0', () => {
  const result = runGate({
    'apps/demo/src/index.ts': `export const s = "a${EM_DASH}b";\n`,
    'scripts/ascii-baseline.txt': 'apps/demo/src/index.ts=5\n',
  });
  expectGateOk(result, /shrink the baseline/);
});

test('pass: generated and dependency dirs are not scanned', () => {
  const offending = `export const s = "a${EM_DASH}b";\n`;
  const result = runGate({
    'apps/demo/src/generated/api.ts': offending,
    'apps/demo/node_modules/pkg/index.js': offending,
    'apps/demo/.output/chunk.js': offending,
  });
  expectGateOk(result);
});
