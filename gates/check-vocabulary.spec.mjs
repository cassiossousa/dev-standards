// Tests for scripts/check-vocabulary.mjs - run with
// `node --test scripts/check-vocabulary.spec.mjs`.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  expectGateFail,
  expectGateOk,
  runGateOnTree,
} from './spec-helpers.mjs';

const SCRIPT = 'scripts/check-vocabulary.mjs';

// Both scan roots must exist for walk() - .gitkeep files create the dirs
// without adding scannable sources.
const EMPTY_ROOTS = {
  'apps/.gitkeep': '',
  'packages/.gitkeep': '',
};

const KIND_UNION = "export type Kind = 'alpha' | 'beta';\n";

const runGate = (files) =>
  runGateOnTree('vocab-', SCRIPT, { ...EMPTY_ROOTS, ...files });

test('pass: a single union declaration is one vocabulary', () => {
  const result = runGate({
    'apps/demo/src/types.ts':
      "export type Kind = 'alpha' | 'beta' | 'gamma';\n",
  });
  expectGateOk(result);
  assert.match(result.stdout, /Vocab check OK/);
});

test('falsification: same literal set declared twice in one workspace fails', () => {
  const result = runGate({
    'apps/demo/src/a.ts': KIND_UNION,
    'apps/demo/src/b.ts': "export type Other = 'beta' | 'alpha';\n",
  });
  expectGateFail(result);
  assert.match(result.stdout, /declared 2x \(apps\/demo\)/);
});

test('pass: identical sets in different workspaces do not collide', () => {
  const result = runGate({
    'apps/demo/src/types.ts': KIND_UNION,
    'packages/other/src/types.ts': KIND_UNION,
  });
  expectGateOk(result);
  assert.match(result.stdout, /Vocab check OK/);
});

test('falsification: z.enum literal list duplicating a union fails', () => {
  const result = runGate({
    'apps/demo/src/types.ts': KIND_UNION,
    'apps/demo/src/schema.ts':
      "import { z } from 'zod';\nexport const kind = z.enum(['alpha', 'beta']);\n",
  });
  expectGateFail(result);
  assert.match(result.stdout, /declared 2x \(apps\/demo\)/);
});

test('pass: array literal and union with different sets are distinct', () => {
  const result = runGate({
    'apps/demo/src/types.ts': KIND_UNION,
    'apps/demo/src/options.ts':
      "export const OPTIONS = ['alpha', 'beta', 'gamma'] as const;\n",
  });
  expectGateOk(result);
});

test('pass: interface property unions and key maps are recognized', () => {
  const result = runGate({
    'apps/demo/src/types.ts':
      "export interface Row {\n  kind: 'alpha' | 'beta';\n  tag: string;\n}\n" +
      "export const labels = { alpha: 'A', beta: 'B', gamma: 'G' };\n",
  });
  expectGateOk(result);
  assert.match(result.stdout, /Vocab check OK/);
});
