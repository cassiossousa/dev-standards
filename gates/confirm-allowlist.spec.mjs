// Tests for scripts/confirm-allowlist.mjs - run with
// `node --test scripts/confirm-allowlist.spec.mjs`.
import test from 'node:test';
import {
  expectGateFail,
  expectGateOk,
  runGateOnTree,
} from './spec-helpers.mjs';

const SCRIPT = 'scripts/confirm-allowlist.mjs';
const PREFIX = 'reg-allowlist-';

const REAL_SPEC = [
  "import { test } from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { w } from './widget';",
  "test('works', () => {",
  '  assert.equal(w, 1);',
  '});',
  '',
].join('\n');

function allowlist(entries) {
  return { '.regression-gate-allowlist.json': JSON.stringify(entries) };
}

function entry(p, category, extra = {}) {
  return { path: p, reason: 'test fixture', category, ...extra };
}

test('pass: no allowlist file', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    'apps/demo/src/widget.ts': 'export const w = 1;\n',
  });
  expectGateOk(result);
});

test('pass: covered-elsewhere proven by an importing spec', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    'apps/demo/src/feature/widget.ts': 'export const w = 1;\n',
    'apps/demo/src/feature/widget.spec.ts': REAL_SPEC,
    ...allowlist([
      entry('apps/demo/src/feature/widget.ts', 'covered-elsewhere'),
    ]),
  });
  expectGateOk(result);
});

test('falsification: covered-elsewhere without an importing spec fails', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    'apps/demo/src/feature/widget.ts': 'export const w = 1;\n',
    'apps/demo/src/feature/widget.spec.ts':
      "import { test } from 'node:test';\ntest('x', () => {});\n",
    ...allowlist([
      entry('apps/demo/src/feature/widget.ts', 'covered-elsewhere'),
    ]),
  });
  expectGateFail(result, /not reached by any asserting spec/);
});

test('pass: entrypoint proven by index.html reference', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    'apps/demo/index.html':
      '<script type="module" src="/src/main.tsx"></script>\n',
    'apps/demo/src/main.tsx': 'console.log("boot");\n',
    ...allowlist([entry('apps/demo/src/main.tsx', 'entrypoint')]),
  });
  expectGateOk(result);
});

test('falsification: entrypoint deep in feature code fails', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    'apps/demo/index.html': '<script src="/src/main.tsx"></script>\n',
    'apps/demo/src/main.tsx': 'console.log("boot");\n',
    'apps/demo/src/feature/main.tsx': 'export const m = 1;\n',
    ...allowlist([entry('apps/demo/src/feature/main.tsx', 'entrypoint')]),
  });
  expectGateFail(result, /not directly under a src\/ root/);
});

test('falsification: entrypoint basename without src root fails', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    'lib/main.ts': 'export const m = 1;\n',
    ...allowlist([entry('lib/main.ts', 'entrypoint')]),
  });
  expectGateFail(result, /entrypoint/);
});

test('falsification: removed categories are rejected', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    'scripts/mystery.mjs': 'console.log("?");\n',
    ...allowlist([entry('scripts/mystery.mjs', 'manual-ops')]),
  });
  expectGateFail(result, /invalid "category"|unknown category/);
});

test('falsification: stale entry fails', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    'apps/demo/src/real.ts': 'export const r = 1;\n',
    ...allowlist([entry('scripts/gone-forever.mjs', 'covered-elsewhere')]),
  });
  expectGateFail(result, /Stale allowlist entry/);
});

test('falsification: malformed allowlist JSON fails', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    '.regression-gate-allowlist.json': '{not json',
  });
  expectGateFail(result, /malformed|invalid JSON/);
});
