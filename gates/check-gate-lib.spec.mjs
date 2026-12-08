// Tests for scripts/check-gate-lib.mjs - run with
// `node --test scripts/check-gate-lib.spec.mjs`.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import {
  hasSkippedSegment,
  loadBaselineDiff,
  scanEntries,
  sourceFiles,
  toRelPath,
  tsSourceFile,
} from './check-gate-lib.mjs';
import { makeTmpRoot } from './spec-helpers.mjs';

const A_TS = 'apps/demo/src/a.ts';
const B_TS = 'apps/demo/src/b.ts';

test('toRelPath normalizes separators to posix', () => {
  assert.equal(toRelPath('/repo', '/repo/apps/x/src/a.ts'), 'apps/x/src/a.ts');
});

test('hasSkippedSegment flags generated/dependency dirs only', () => {
  assert.equal(hasSkippedSegment('apps/x/node_modules/y/index.ts'), true);
  assert.equal(hasSkippedSegment('apps/x/src/generated/api.ts'), true);
  assert.equal(hasSkippedSegment('apps/x/src/components/Button.tsx'), false);
});

test('sourceFiles yields scannable sources under scan dirs only', () => {
  const root = makeTmpRoot('gate-lib-', {
    [A_TS]: 'export const a = 1;\n',
    'apps/demo/src/b.tsx': 'export const b = 2;\n',
    'apps/demo/src/c.css': 'body {}\n',
    'apps/demo/node_modules/pkg/index.js': 'x\n',
    'scripts/tool.mjs': 'export {};\n',
    'README.md': '# hi\n',
  });
  const files = [...sourceFiles(root)].map((f) => path.basename(f));
  assert.deepEqual(files.toSorted(), ['a.ts', 'b.tsx', 'tool.mjs']);
});

test('scanEntries applies the exemption predicate', () => {
  const root = makeTmpRoot('gate-lib-scan-', {
    [A_TS]: 'export const a = 1;\n',
    [B_TS]: 'export const b = 2;\n',
  });
  const rels = [...scanEntries(root, (rel) => rel.endsWith('b.ts'))].map(
    (entry) => entry.rel,
  );
  assert.deepEqual(rels, [A_TS]);
});

test('loadBaselineDiff reports over-baseline counts as failures', () => {
  const root = makeTmpRoot('gate-lib-baseline-', {
    'scripts/baseline.txt': 'apps/demo/src/a.ts=2\n# comment\n',
  });
  const actual = new Map([
    [A_TS, 3],
    [B_TS, 1],
  ]);
  const { failures, shrinkNotes } = loadBaselineDiff(
    root,
    'scripts/baseline.txt',
    actual,
  );
  assert.deepEqual(
    failures.map((f) => [f.rel, f.count, f.allowed]),
    [
      [A_TS, 3, 2],
      [B_TS, 1, 0],
    ],
  );
  assert.deepEqual(shrinkNotes, []);
});

test('loadBaselineDiff reports shrink notes for under-baseline and stale entries', () => {
  const root = makeTmpRoot('gate-lib-shrink-', {
    'scripts/baseline.txt': 'apps/demo/src/a.ts=5\napps/demo/src/gone.ts=2\n',
  });
  const actual = new Map([[A_TS, 1]]);
  const { failures, shrinkNotes } = loadBaselineDiff(
    root,
    'scripts/baseline.txt',
    actual,
  );
  assert.deepEqual(failures, []);
  assert.deepEqual(
    shrinkNotes.map((s) => [s.rel, s.count, s.allowed]),
    [
      [A_TS, 1, 5],
      ['apps/demo/src/gone.ts', 0, 2],
    ],
  );
});

test('tsSourceFile parses TS and TSX kinds', () => {
  const tsFile = tsSourceFile('a.ts', 'export const x: number = 1;\n');
  assert.equal(tsFile.statements.length, 1);
  const tsxFile = tsSourceFile('b.tsx', 'export const el = <div />;\n');
  assert.equal(tsxFile.statements.length, 1);
});
