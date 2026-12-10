import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { makeTmpRoot } from '../spec-helpers.mjs';
import { fileHasRealAssertion } from './assertions.mjs';
import {
  allSpecFiles,
  importCoveredFiles,
  resolveSpecifier,
} from './imports.mjs';

const LEAF = 'apps/demo/src/lib/leaf.ts';
const MID = 'apps/demo/src/lib/mid.ts';

const FILES = {
  [LEAF]: 'export const leaf = 1;\n',
  [MID]: "import { leaf } from './leaf';\nexport const mid = leaf;\n",
  'apps/demo/src/lib/top.ts':
    "import { mid } from './mid';\nexport const top = mid;\n",
  'apps/demo/src/lib/other.ts': 'export const other = 2;\n',
  'apps/demo/src/lib/top.spec.ts':
    "import { top } from './top';\nimport { test } from 'node:test';\ntest('t', () => { if (top !== 1) throw new Error('x'); });\n",
  'apps/demo/src/lib/aliasUser.ts':
    "import { leaf } from '@/lib/leaf';\nexport const aliasUser = leaf;\n",
  'apps/demo/src/lib/aliasUser.spec.ts':
    "import { aliasUser } from './aliasUser';\nimport { test } from 'node:test';\ntest('t', () => { if (aliasUser !== 1) throw new Error('x'); });\n",
  'packages/ui/theme/tokens.ts': 'export const tok = 3;\n',
  'packages/ui/theme/index.ts':
    "export * from './tokens';\nexport const ui = 1;\n",
  'packages/ui/theme.spec.ts':
    "import { tok } from '@career-hub/ui/theme';\nimport { test } from 'node:test';\ntest('t', () => { if (tok !== 3) throw new Error('x'); });\n",
};

test('resolveSpecifier resolves relative, @/ alias, and package specifiers', () => {
  const root = makeTmpRoot('cnci-resolve-', FILES);
  assert.equal(resolveSpecifier('./leaf', MID, root), LEAF);
  assert.equal(
    resolveSpecifier('@/lib/leaf', 'apps/demo/src/lib/aliasUser.ts', root),
    LEAF,
  );
  assert.equal(
    resolveSpecifier('@career-hub/ui/theme', 'packages/ui/theme.spec.ts', root),
    'packages/ui/theme/index.ts',
  );
  assert.equal(resolveSpecifier('react', MID, root), null);
});

test('importCoveredFiles reaches transitive imports from asserting specs', () => {
  const root = makeTmpRoot('cnci-covered-', FILES);
  const covered = importCoveredFiles(root, allSpecFiles(root), () => true);
  for (const expected of [
    LEAF,
    MID,
    'apps/demo/src/lib/top.ts',
    'apps/demo/src/lib/aliasUser.ts',
    'packages/ui/theme/tokens.ts',
    'packages/ui/theme/index.ts',
  ]) {
    assert.ok(covered.has(expected), `expected ${expected} covered`);
  }
  assert.ok(!covered.has('apps/demo/src/lib/other.ts'));
});

test('specs without assertions cover nothing', () => {
  const root = makeTmpRoot('cnci-noassert-', FILES);
  const covered = importCoveredFiles(root, allSpecFiles(root), () => false);
  assert.equal(covered.size, 0);
});

test('unresolvable relative specifiers are skipped, not fatal', () => {
  const root = makeTmpRoot('cnci-ghost-', {
    'apps/demo/src/lib/real.ts': 'export const r = 1;\n',
    'apps/demo/src/lib/real.spec.ts':
      "import './ghost';\nimport { test } from 'node:test';\ntest('t', () => { if (1 !== 1) throw new Error('x'); });\n",
  });
  const covered = importCoveredFiles(root, allSpecFiles(root), () => true);
  assert.ok(covered.has('apps/demo/src/lib/real.spec.ts'));
  assert.ok(!covered.has('apps/demo/src/lib/real.ts'));
});

test('asserting spec naming a script basename covers it without an import', () => {
  const root = makeTmpRoot('cnci-spawn-', {
    'scripts/hook.mjs': 'process.exit(0);\n',
    'scripts/hook.spec.mjs':
      "import { test } from 'node:test';\nconst SCRIPT = 'hook.mjs';\ntest('t', () => { if (SCRIPT === '') throw new Error('x'); });\n",
  });
  const covered = importCoveredFiles(root, allSpecFiles(root), () => true);
  assert.ok(covered.has('scripts/hook.mjs'));
});

test('asserting spec naming a script by repo-relative path covers it', () => {
  const root = makeTmpRoot('cnci-path-', {
    'scripts/hook.mjs': 'process.exit(0);\n',
    'scripts/hook.spec.mjs':
      "import { test } from 'node:test';\nconst SCRIPT = 'scripts/hook.mjs';\ntest('t', () => { if (SCRIPT === '') throw new Error('x'); });\n",
  });
  const covered = importCoveredFiles(root, allSpecFiles(root), () => true);
  assert.ok(covered.has('scripts/hook.mjs'));
});

test('falsification: unquoted mentions and stub specs cover nothing', () => {
  const root = makeTmpRoot('cnci-mention-', {
    'scripts/hook.mjs': 'process.exit(0);\n',
    'scripts/mention.spec.mjs':
      '// prose mentions hook.mjs without quotes\n' +
      "import assert from 'node:assert/strict';\n" +
      "import { test } from 'node:test';\n" +
      "test('t', () => { assert.equal(1, 1); });\n",
    'scripts/stub.spec.mjs':
      "const SCRIPT = 'hook.mjs';\nimport { test } from 'node:test';\ntest('t', () => {});\n",
  });
  const covered = importCoveredFiles(root, allSpecFiles(root), (rel) =>
    fileHasRealAssertion(path.join(root, rel)),
  );
  assert.ok(!covered.has('scripts/hook.mjs'));
});
