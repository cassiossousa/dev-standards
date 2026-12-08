// Shared fixtures for check-new-code-tests spec files - synthetic repos and
// spec-file contents exercising the gate's pass/fail paths.
import {
  commitAll,
  git,
  makeTmpRoot,
  writeTree,
} from '../spec-helpers.mjs';

export const SCRIPT = 'scripts/new-code/check-new-code-tests.mjs';
export const EXPORT_X = 'export const x = 1;\n';
export const EXPORT_V1 = 'export const v1 = 1;\n';
export const EXPORT_W = 'export const w = 1;\n';

// origin/main is v1 and HEAD is v2; later writes test the working-tree diff.
export function makeRepo(v1Files, v2Files = {}) {
  const root = makeTmpRoot('new-code-tests-', v1Files);
  git(root, ['init', '-qb', 'main']);
  commitAll(root, 'v1');
  git(root, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  writeTree(root, v2Files);
  commitAll(root, 'v2');
  return root;
}

const SPEC_TEST_IMPORT = "import { test } from 'node:test';\n";
const SPEC_TEST_OPEN = "test('works', () => {\n";

export const REAL_SPEC =
  SPEC_TEST_IMPORT +
  "import assert from 'node:assert/strict';\n" +
  SPEC_TEST_OPEN +
  '  assert.equal(1, 1);\n' +
  '});\n';

export const STUB_SPEC = `${SPEC_TEST_IMPORT}${SPEC_TEST_OPEN}  // no assertion here\n});\n`;

export const IMPORTING_SPEC =
  SPEC_TEST_IMPORT +
  "import assert from 'node:assert/strict';\n" +
  "import { x } from './impl';\n" +
  SPEC_TEST_OPEN +
  '  assert.equal(x, 1);\n' +
  '});\n';
