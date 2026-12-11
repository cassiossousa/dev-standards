// Tests for scripts/repo-root.mjs - run with
// `node --test scripts/repo-root.spec.mjs`.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { workspaceDirs } from './repo-root.mjs';
import { makeTmpRoot } from './spec-helpers.mjs';

test('workspaceDirs lists apps/ and packages/ subdirectories only', () => {
  const root = makeTmpRoot('repo-root-', {
    'apps/web/src/index.ts': 'export {};\n',
    'packages/ui/src/index.ts': 'export {};\n',
    'apps/not-a-dir.txt': 'a file, not a workspace\n',
  });
  assert.deepEqual(workspaceDirs(root), [
    path.join('apps', 'web'),
    path.join('packages', 'ui'),
  ]);
});

test('workspaceDirs returns empty when group dirs are absent', () => {
  const root = makeTmpRoot('repo-root-empty-', {
    'README.md': '# fixture\n',
  });
  assert.deepEqual(workspaceDirs(root), []);
});
