// Tests for scripts/checkNewCodeAssertions.mjs - run with
// `node --test scripts/checkNewCodeAssertions.spec.mjs`.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileHasRealAssertion } from './assertions.mjs';

function withSpec(content, fn) {
  const dir = mkdtempSync(path.join(tmpdir(), 'assert-'));
  try {
    const file = path.join(dir, 'thing.spec.ts');
    writeFileSync(file, content);
    return fn(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('jest expect inside an it() callback counts', () => {
  withSpec("it('works', () => { expect(1).toBe(1); });\n", (file) =>
    assert.equal(fileHasRealAssertion(file), true),
  );
});

test('node:test with assert.strictEqual counts', () => {
  withSpec(
    "import assert from 'node:assert/strict';\ntest('x', () => assert.strictEqual(1, 1));\n",
    (file) => assert.equal(fileHasRealAssertion(file), true),
  );
});

test('destructured assert named imports count', () => {
  withSpec(
    "import { strictEqual } from 'node:assert';\ntest('x', () => { strictEqual(1, 1); });\n",
    (file) => assert.equal(fileHasRealAssertion(file), true),
  );
});

test('empty test bodies do not count', () => {
  withSpec("it('x', () => {});\n", (file) =>
    assert.equal(fileHasRealAssertion(file), false),
  );
});

test('assertions outside a test callback do not count', () => {
  withSpec('expect(1).toBe(1);\nfunction helper() { return 1; }\n', (file) =>
    assert.equal(fileHasRealAssertion(file), false),
  );
});

test('assertions in non-test callables alone do not count', () => {
  withSpec('const check = () => { expect(1).toBe(1); };\n', (file) =>
    assert.equal(fileHasRealAssertion(file), false),
  );
});
