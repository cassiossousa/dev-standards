// Tests for scripts/new-code/evaluate.mjs - the change-set scoring half of
// check-new-code-tests.mjs. Also covers changed-files.mjs transitively.
import assert from 'node:assert/strict';
import test from 'node:test';
import { git, makeTmpRoot, writeTree } from '../spec-helpers.mjs';
import { evaluateChangeSet } from './evaluate.mjs';
import {
  EXPORT_V1,
  EXPORT_W,
  makeRepo,
  REAL_SPEC,
} from './fixtures.mjs';

test('returns null when no base ref exists', () => {
  const root = makeTmpRoot('eval-nobase-', { 'a.ts': 'export const a = 1;\n' });
  assert.equal(evaluateChangeSet(root, {}), null);
});

test('staged evaluation reports an uncovered target', () => {
  const root = makeRepo({ 'apps/demo/src/index.ts': EXPORT_V1 });
  writeTree(root, { 'apps/demo/src/feat.ts': EXPORT_W });
  git(root, ['add', 'apps/demo/src/feat.ts']);

  const result = evaluateChangeSet(root, { staged: true });
  assert.ok(
    result.failures.some(
      (f) => typeof f === 'object' && f.target === 'apps/demo/src/feat.ts',
    ),
  );
});

test('staged evaluation passes when the spec is staged too', () => {
  const root = makeRepo({ 'apps/demo/src/index.ts': EXPORT_V1 });
  writeTree(root, {
    'apps/demo/src/feat.ts': EXPORT_W,
    'apps/demo/src/feat.spec.ts': REAL_SPEC,
  });
  git(root, ['add', 'apps/demo/src/feat.ts', 'apps/demo/src/feat.spec.ts']);

  const result = evaluateChangeSet(root, { staged: true });
  assert.deepEqual(result.failures, []);
  assert.equal(result.targetCount, 1);
});
