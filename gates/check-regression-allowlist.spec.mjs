// Tests for scripts/check-regression-allowlist.mjs - run with
// `node --test scripts/check-regression-allowlist.spec.mjs`.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  expectGateFail,
  expectGateOk,
  runGateOnTree,
} from './spec-helpers.mjs';

const SCRIPT = 'scripts/check-regression-allowlist.mjs';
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

test('pass: manual-ops proven by shebang', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    'scripts/backup-prod.mjs': '#!/usr/bin/env node\nconsole.log("backup");\n',
    ...allowlist([entry('scripts/backup-prod.mjs', 'manual-ops')]),
  });
  expectGateOk(result);
});

test('pass: manual-ops proven by package.json script', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    'package.json': JSON.stringify({
      scripts: { 'db:restore': 'node scripts/restore-prod.mjs' },
    }),
    'scripts/restore-prod.mjs': 'console.log("restore");\n',
    ...allowlist([entry('scripts/restore-prod.mjs', 'manual-ops')]),
  });
  expectGateOk(result);
});

test('falsification: manual-ops on a non-ops file fails', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    'apps/demo/src/util.ts': 'export const u = 1;\n',
    ...allowlist([entry('apps/demo/src/util.ts', 'manual-ops')]),
  });
  expectGateFail(result, /not an executable under scripts/);
});

test('falsification: orphan manual-ops script fails', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    'scripts/mystery.mjs': 'console.log("?");\n',
    ...allowlist([entry('scripts/mystery.mjs', 'manual-ops')]),
  });
  expectGateFail(result, /no shebang and no package.json script/);
});

test('pass: types-only proven by .d.ts', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    'packages/ui/src/types.d.ts': 'export interface Foo { x: string }\n',
    ...allowlist([entry('packages/ui/src/types.d.ts', 'types-only')]),
  });
  expectGateOk(result);
});

test('pass: types-only proven by pure type module', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    'packages/ui/src/contracts.ts':
      'export interface Contract { id: string }\nexport type Kind = "a" | "b";\n',
    ...allowlist([entry('packages/ui/src/contracts.ts', 'types-only')]),
  });
  expectGateOk(result);
});

test('falsification: types-only on runtime code fails', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    'packages/ui/src/widget.ts':
      'export const w = compute();\nfunction compute() { return 1; }\n',
    ...allowlist([entry('packages/ui/src/widget.ts', 'types-only')]),
  });
  expectGateFail(result, /not a pure type module/);
});

test('pass: verify-step proven by package.json script', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    'package.json': JSON.stringify({
      scripts: { 'check:contract': 'node scripts/check-api-contract.mjs' },
    }),
    'scripts/check-api-contract.mjs': 'console.log("contract");\n',
    ...allowlist([entry('scripts/check-api-contract.mjs', 'verify-step')]),
  });
  expectGateOk(result);
});

test('falsification: verify-step unreferenced fails', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    'scripts/orphan-gate.mjs': 'console.log("orphan");\n',
    ...allowlist([entry('scripts/orphan-gate.mjs', 'verify-step')]),
  });
  expectGateFail(result, /not referenced by any package.json script/);
});

test('falsification: stale entry fails', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    'apps/demo/src/real.ts': 'export const r = 1;\n',
    ...allowlist([entry('scripts/gone-forever.mjs', 'manual-ops')]),
  });
  expectGateFail(result, /Stale allowlist entry/);
});

test('falsification: malformed allowlist JSON fails', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    '.regression-gate-allowlist.json': '{not json',
  });
  expectGateFail(result, /malformed|invalid JSON/);
});
