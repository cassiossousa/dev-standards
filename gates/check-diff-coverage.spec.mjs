import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  allowlistedNoData,
  evaluate,
  parseDiffLines,
} from './check-diff-coverage.mjs';
import {
  istanbulCoverage,
  v8CoverageIndex,
  v8FileHits,
} from './diff-coverage-data.mjs';
import { runScriptsCoverage } from './run-scripts-coverage.mjs';
import { makeTmpRoot, runRepoScript, writeTree } from './spec-helpers.mjs';

const A_TS = 'apps/demo/src/a.ts';
const GATE_MJS = 'scripts/gate.mjs';
const TEST_UTILS_PATH = 'apps/job-tracker/src/test/TestUtils.tsx';

const hitSets = (exec, covered) => ({
  exec: new Set(exec),
  covered: new Set(covered),
});

const DIFF =
  `+++ b/${A_TS}\n` +
  '@@ -10,0 +11,3 @@\n' +
  '+x = 1\n' +
  '+y = 2\n' +
  '+z = 3\n' +
  `+++ b/${GATE_MJS}\n` +
  '@@ -4,1 +4,2 @@\n' +
  '-old\n' +
  '+new1\n' +
  '+new2\n';

test('parseDiffLines maps hunks to new-side line numbers', () => {
  const changed = parseDiffLines(DIFF);
  assert.deepEqual([...changed.get(A_TS)], [11, 12, 13]);
  assert.deepEqual([...changed.get(GATE_MJS)], [4, 5]);
});

test('evaluate counts covered executable lines and reports misses', () => {
  const root = makeTmpRoot('dcov-eval-', {});
  const changed = new Map([
    [A_TS, new Set([1, 2, 3])],
    [GATE_MJS, new Set([7])],
    ['apps/demo/src/types.ts', new Set([1])],
  ]);
  const result = evaluate({
    changed,
    root,
    istanbul: new Map([[A_TS, hitSets([1, 2, 3], [1, 3])]]),
    v8Index: new Map(),
  });
  // types.ts has no file on disk and no coverage entry -> noData.
  assert.equal(result.covered, 2);
  assert.equal(result.total, 3);
  assert.deepEqual(result.uncovered.get(A_TS), [2]);
  assert.deepEqual(result.noData, ['apps/demo/src/types.ts', GATE_MJS]);
});

test('evaluate skips files that are not targets', () => {
  const root = makeTmpRoot('dcov-notarget-', {});
  const changed = new Map([
    ['apps/demo/src/a.spec.ts', new Set([1])],
    ['docs/guide.md', new Set([1])],
  ]);
  const result = evaluate({
    changed,
    root,
    istanbul: new Map(),
    v8Index: new Map(),
  });
  assert.equal(result.total, 0);
  assert.equal(result.noData.length, 0);
});

test('allowlist identifies only the exact matching no-data path', () => {
  const noData = [
    TEST_UTILS_PATH,
    'apps/job-tracker/src/test/OtherTestHelper.tsx',
  ];
  const entries = [
    {
      path: TEST_UTILS_PATH,
      reason: 'Jest excludes src/test from coverage collection.',
      scope: 'diff-coverage',
    },
  ];
  assert.deepEqual(allowlistedNoData(noData, entries), [TEST_UTILS_PATH]);
});

test('v8FileHits marks lines inside ran ranges covered', () => {
  const root = makeTmpRoot('dcov-v8-', {
    [GATE_MJS]: 'const a = 1;\nconst b = 2;\n// note\nconst c = 3;\n',
  });
  const abs = path.join(root, 'scripts', 'gate.mjs');
  // Whole-file range count=1 with an inner count=0 block over line 2.
  const text = 'const a = 1;\nconst b = 2;\n// note\nconst c = 3;\n';
  const line2Start = text.indexOf('const b');
  const line2End = text.indexOf('\n', line2Start) + 1;
  const hits = v8FileHits(abs, [
    [
      { start: 0, end: text.length, count: 1 },
      { start: line2Start, end: line2End, count: 0 },
    ],
  ]);
  assert.ok(hits.covered.has(1));
  assert.ok(hits.exec.has(2));
  assert.ok(!hits.covered.has(2));
  assert.ok(!hits.exec.has(3)); // comment line skipped
  assert.ok(hits.covered.has(4));
});

test('v8FileHits unions hits across entries of differing granularity', () => {
  // Regression: an import-only process emits fine-grained count-0 ranges
  // while the running process emits one coarse count-1 range. Merging by
  // span would shadow the hit; per-entry evaluation must not.
  const root = makeTmpRoot('dcov-v8merge-', {
    [GATE_MJS]: 'const a = 1;\nconst b = 2;\n',
  });
  const abs = path.join(root, 'scripts', 'gate.mjs');
  const text = 'const a = 1;\nconst b = 2;\n';
  const line2Start = text.indexOf('const b');
  const line2End = text.length;
  const hits = v8FileHits(abs, [
    // Import-only entry: every line its own zero-count range.
    [
      { start: 0, end: line2Start, count: 0 },
      { start: line2Start, end: line2End, count: 0 },
    ],
    // Running entry: one coarse range covering the whole file.
    [{ start: 0, end: text.length, count: 1 }],
  ]);
  assert.ok(hits.covered.has(1));
  assert.ok(hits.covered.has(2));
});

test('v8FileHits falls back to line-overlapping ranges, skips unranged lines', () => {
  const root = makeTmpRoot('dcov-v8fb-', {
    [GATE_MJS]: 'aa = f();\nbb = 2;\ncc = 3;\n',
  });
  const abs = path.join(root, 'scripts', 'gate.mjs');
  const text = 'aa = f();\nbb = 2;\ncc = 3;\n';
  // Range starts mid-line-1, after the first token: innermost-at-pos finds
  // nothing, so the span-overlap fallback decides. Lines 2-3 have no
  // overlapping range at all and stay non-executable.
  const fStart = text.indexOf('f()');
  const hits = v8FileHits(abs, [
    [{ start: fStart, end: fStart + 3, count: 1 }],
  ]);
  assert.ok(hits.exec.has(1));
  assert.ok(hits.covered.has(1));
  assert.ok(!hits.exec.has(2));
  assert.ok(!hits.exec.has(3));
});

test('runScriptsCoverage emits V8 JSON for the fixture suite', () => {
  const root = makeTmpRoot('dcov-runner-', {
    'scripts/tiny.spec.mjs':
      "import { test } from 'node:test';\ntest('t', () => {});\n",
  });
  const result = runScriptsCoverage(root);
  assert.equal(result.status, 0);
  const v8Dir = path.join(root, 'coverage', 'v8-scripts');
  assert.ok(existsSync(v8Dir));
  assert.ok(readdirSync(v8Dir).length > 0);
});

test('run-scripts-coverage CLI cleans stale artifacts and honors --root', () => {
  const root = makeTmpRoot('dcov-cli-runner-', {
    'scripts/tiny.spec.mjs':
      "import { test } from 'node:test';\ntest('t', () => {});\n",
  });
  const v8Dir = path.join(root, 'coverage', 'v8-scripts');
  mkdirSync(v8Dir, { recursive: true });
  const stale = path.join(v8Dir, 'stale.json');
  writeFileSync(stale, '{}');
  const result = runRepoScript('scripts/run-scripts-coverage.mjs', [
    '--root',
    root,
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!existsSync(stale));
  assert.ok(readdirSync(v8Dir).length > 0);
});

const ISTANBUL = {
  statementMap: {
    0: { start: { line: 1, column: 0 }, end: { line: 1, column: 10 } },
    1: { start: { line: 2, column: 0 }, end: { line: 2, column: 10 } },
  },
  s: { 0: 1, 1: 0 },
};

test('istanbulCoverage reads workspace coverage-final.json files', () => {
  const root = makeTmpRoot('dcov-istanbul-', {});
  const absKey = path.join(root, 'apps', 'demo', 'src', 'a.ts');
  writeTree(root, {
    'apps/demo/coverage/coverage-final.json': JSON.stringify({
      files: { [absKey]: ISTANBUL },
    }),
  });
  const hits = istanbulCoverage(root);
  const fileHits = hits.get('apps/demo/src/a.ts');
  assert.ok(fileHits.exec.has(1) && fileHits.exec.has(2));
  assert.ok(fileHits.covered.has(1));
  assert.ok(!fileHits.covered.has(2));
});

test('v8CoverageIndex keeps per-process entries separate', () => {
  const dir = path.join(makeTmpRoot('dcov-v8idx-', {}), 'v8');
  mkdirSync(dir, { recursive: true });
  const abs = path.join(dir, '..', 'mod.mjs');
  const entry = (count) =>
    JSON.stringify({
      result: [
        {
          url: pathToFileURL(abs).href,
          functions: [{ ranges: [{ startOffset: 0, endOffset: 50, count }] }],
        },
      ],
    });
  writeFileSync(path.join(dir, 'a.json'), entry(0));
  writeFileSync(path.join(dir, 'b.json'), entry(3));
  const index = v8CoverageIndex(dir);
  const entries = index.get(abs);
  assert.equal(entries.length, 2);
  assert.deepEqual(
    entries.map((ranges) => ranges[0].count),
    [0, 3],
  );
});
