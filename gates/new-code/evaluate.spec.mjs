// Tests for scripts/new-code/evaluate.mjs - the change-set scoring half of
// check-new-code-tests.mjs. Also covers changed-files.mjs transitively.
import assert from 'node:assert/strict';
import test from 'node:test';
import { git, makeTmpRoot, writeTree } from '../spec-helpers.mjs';
import { createAssertionChecker, evaluateChangeSet } from './evaluate.mjs';
import { EXPORT_V1, EXPORT_W, makeRepo, REAL_SPEC } from './fixtures.mjs';

const FEAT_TS = 'apps/demo/src/feat.ts';

test('returns null when no base ref exists', () => {
  const root = makeTmpRoot('eval-nobase-', { 'a.ts': 'export const a = 1;\n' });
  assert.equal(evaluateChangeSet(root, {}), null);
});

test('staged evaluation reports an uncovered target', () => {
  const root = makeRepo({ 'apps/demo/src/index.ts': EXPORT_V1 });
  writeTree(root, { [FEAT_TS]: EXPORT_W });
  git(root, ['add', FEAT_TS]);

  const result = evaluateChangeSet(root, { staged: true });
  assert.ok(
    result.failures.some(
      (f) => typeof f === 'object' && f.target === FEAT_TS,
    ),
  );
});

test('staged evaluation passes when the spec is staged too', () => {
  const root = makeRepo({ 'apps/demo/src/index.ts': EXPORT_V1 });
  writeTree(root, {
    [FEAT_TS]: EXPORT_W,
    'apps/demo/src/feat.spec.ts': REAL_SPEC,
  });
  git(root, ['add', FEAT_TS, 'apps/demo/src/feat.spec.ts']);

  const result = evaluateChangeSet(root, { staged: true });
  assert.deepEqual(result.failures, []);
  assert.equal(result.targetCount, 1);
});

test('assertion checker treats unreadable files as assertion-free', () => {
  const root = makeTmpRoot('eval-assert-', {});
  assert.equal(createAssertionChecker(root)('missing/file.ts'), false);
});
