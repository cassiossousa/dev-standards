// Tests for scripts/verify-suites.mjs - run with
// `node --test scripts/verify-suites.spec.mjs`.
import assert from 'node:assert/strict';
import test from 'node:test';

import { parseSteps } from './verify-suites.mjs';

test('parseSteps parses string tokens into id-tagged steps', () => {
  assert.deepEqual(
    parseSteps(['check-fast', 'check-coverage|--|--runInBand']),
    [
      { name: 'check-fast', args: [], dependsOn: [], id: 'check-fast|' },
      {
        name: 'check-coverage',
        args: ['--', '--runInBand'],
        dependsOn: [],
        id: 'check-coverage|--|--runInBand',
      },
    ],
  );
});

test('parseSteps reads object entries and resolves dependsOn names to ids', () => {
  const steps = parseSteps([
    'build',
    { name: 'bundle', dependsOn: ['build'] },
    { name: 'lint', args: ['--fix'] },
  ]);
  assert.deepEqual(steps[1].dependsOn, ['build|']);
  assert.deepEqual(steps[2], {
    name: 'lint',
    args: ['--fix'],
    dependsOn: [],
    id: 'lint|--fix',
  });
});

test('parseSteps keeps literal dependsOn values that match no sibling name', () => {
  const steps = parseSteps([{ name: 'a', dependsOn: ['external-id|'] }]);
  assert.deepEqual(steps[0].dependsOn, ['external-id|']);
});

test('parseSteps drops invalid entries', () => {
  assert.deepEqual(
    parseSteps([null, {}, { name: 7 }, '', '|only-args', { name: '' }]),
    [],
  );
});
