// Unit tests for check-diff-coverage.mjs evaluation and
// diff-coverage-data.mjs summary extraction - run with
// `node --test gates/check-diff-coverage.spec.mjs`.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  buildBaseline,
  evaluate,
  loadBaseline,
} from './check-diff-coverage.mjs';
import {
  istanbulSummaries,
  summarizeHits,
  v8CoverageIndex,
  v8Summaries,
} from './diff-coverage-data.mjs';
import { coverageJson, istanbulEntry } from './diff-coverage-fixtures.mjs';
import { makeTmpRoot, writeTree } from './spec-helpers.mjs';

const A_TS = 'apps/demo/src/a.ts';
const GATE_MJS = 'scripts/gate.mjs';

const summary = (lines, branches = null) => ({
  lines: { covered: lines[0], total: lines[1] },
  branches:
    branches === null ? null : { covered: branches[0], total: branches[1] },
});

function evalCtx(overrides = {}) {
  return {
    changed: [A_TS],
    root: makeTmpRoot('dcov-eval-', {}),
    istanbul: new Map([[A_TS, summary([8, 10], [4, 5])]]),
    v8: new Map(),
    baseline: {
      [A_TS]: {
        lines: { covered: 9, total: 10 },
        branches: { covered: 4, total: 5 },
      },
    },
    ...overrides,
  };
}

test('evaluate fails when line coverage drops below baseline + epsilon', () => {
  // baseline 90%, actual 80% -> 10pt drop > 0.5 epsilon.
  const result = evaluate(evalCtx());
  assert.equal(result.violations.length, 1);
  assert.equal(result.violations[0].kind, 'regression');
  assert.match(result.violations[0].detail, /lines 80\.0% dropped/);
});

test('evaluate passes on equal or improved coverage', () => {
  const root = makeTmpRoot('dcov-eval-ok-', {});
  const ok = evaluate(
    evalCtx({
      root,
      istanbul: new Map([[A_TS, summary([9, 10], [4, 5])]]),
    }),
  );
  assert.equal(ok.violations.length, 0);
  const better = evaluate(
    evalCtx({
      root,
      istanbul: new Map([[A_TS, summary([10, 10], [5, 5])]]),
    }),
  );
  assert.equal(better.violations.length, 0);
});

test('evaluate epsilon boundary: sub-epsilon drops pass', () => {
  const root = makeTmpRoot('dcov-eps-', {});
  const baseline = {
    [A_TS]: {
      lines: { covered: 1000, total: 1000 },
      branches: { covered: 1000, total: 1000 },
    },
  };
  const violationsFor = (covered) =>
    evaluate(
      evalCtx({
        root,
        istanbul: new Map([[A_TS, summary([covered, 1000], [covered, 1000])]]),
        baseline,
      }),
    ).violations.length;
  assert.equal(violationsFor(995), 0); // 0.5pt drop == epsilon, not >
  assert.equal(violationsFor(994), 1); // 0.6pt > 0.5
});

test('evaluate fails on branch coverage drop even when lines hold', () => {
  const result = evaluate(
    evalCtx({
      istanbul: new Map([[A_TS, summary([10, 10], [3, 5])]]),
    }),
  );
  assert.equal(result.violations.length, 1);
  assert.match(result.violations[0].detail, /branches 60\.0% dropped/);
});

test('evaluate skips branch comparison for line-only (V8) summaries', () => {
  const root = makeTmpRoot('dcov-v8only-', {});
  const result = evaluate(
    evalCtx({
      changed: [GATE_MJS],
      root,
      istanbul: new Map(),
      v8: new Map([[GATE_MJS, summary([5, 10])]]),
      baseline: {
        [GATE_MJS]: {
          lines: { covered: 10, total: 10 },
          // baseline carries branches but V8 cannot measure them -> skip.
        },
      },
    }),
  );
  // lines dropped 50% -> still a violation, but only on lines.
  assert.equal(result.violations.length, 1);
  assert.doesNotMatch(result.violations[0].detail, /branches/);
});

test('evaluate enforces the floor for files absent from baseline', () => {
  const root = makeTmpRoot('dcov-floor-', {
    'standards.config.json': JSON.stringify({
      gateConfig: {
        diffCoverage: {
          floors: { 'apps/demo': { lines: 90, branches: 90 } },
        },
      },
    }),
  });
  const fail = evaluate(
    evalCtx({
      root,
      istanbul: new Map([[A_TS, summary([8, 10], [8, 10])]]),
      baseline: {},
    }),
  );
  assert.equal(fail.violations.length, 1);
  assert.equal(fail.violations[0].kind, 'floor');
  assert.match(fail.violations[0].detail, /lines 80\.0% < floor 90%/);
  const pass = evaluate(
    evalCtx({
      root,
      istanbul: new Map([[A_TS, summary([9, 10], [9, 10])]]),
      baseline: {},
    }),
  );
  assert.equal(pass.violations.length, 0);
});

test('evaluate uses the default floor when no config exists', () => {
  const result = evaluate(
    evalCtx({
      istanbul: new Map([[A_TS, summary([7, 10], null)]]),
      baseline: {},
    }),
  );
  // 70% lines < default 80 floor; branches null -> skipped.
  assert.equal(result.violations.length, 1);
  assert.match(result.violations[0].detail, /lines 70\.0% < floor 80%/);
});

test('evaluate reports no-data for V8 files but skips istanbul-excluded files', () => {
  const root = makeTmpRoot('dcov-nodata-', {});
  const result = evaluate(
    evalCtx({
      changed: [A_TS, GATE_MJS, 'apps/demo/src/excluded.ts'],
      root,
      istanbul: new Map([[A_TS, summary([10, 10], [10, 10])]]),
      v8: new Map(),
      baseline: {},
    }),
  );
  const kinds = result.violations.map((v) => `${v.kind}:${v.rel}`);
  assert.deepEqual(kinds, [`no-data:${GATE_MJS}`]);
  // a.ts below floor? it is in baseline? baseline {} -> floor check:
  // 100% passes. excluded.ts has no istanbul entry -> skipped silently.
});

test('istanbulSummaries extracts line and branch counts', () => {
  const root = makeTmpRoot('dcov-ist-', {});
  writeTree(root, {
    'apps/demo/coverage/coverage-final.json': coverageJson(root, {
      [A_TS]: istanbulEntry([1, 0], [[1, 0]]),
    }),
  });
  const map = istanbulSummaries(root);
  const entry = map.get(A_TS);
  assert.deepEqual(entry.lines, { covered: 1, total: 2 });
  assert.deepEqual(entry.branches, { covered: 1, total: 2 });
});

test('istanbulSummaries reports zero branches as 0/0', () => {
  const root = makeTmpRoot('dcov-ist0-', {});
  writeTree(root, {
    'apps/demo/coverage/coverage-final.json': coverageJson(root, {
      [A_TS]: istanbulEntry([1, 1]),
    }),
  });
  const entry = istanbulSummaries(root).get(A_TS);
  assert.deepEqual(entry.branches, { covered: 0, total: 0 });
});

test('istanbulSummaries with a wanted set only reads relevant workspaces', () => {
  const root = makeTmpRoot('dcov-ist-scope-', {});
  writeTree(root, {
    'apps/demo/coverage/coverage-final.json': coverageJson(root, {
      [A_TS]: istanbulEntry([1, 1]),
      'apps/demo/src/b.ts': istanbulEntry([0]),
    }),
    // Unrelated workspace artifact is malformed: scoped reads must skip it.
    'apps/other/coverage/coverage-final.json': '{not json',
  });
  const map = istanbulSummaries(root, new Set([A_TS]));
  assert.deepEqual([...map.keys()], [A_TS]);
});

test('v8CoverageIndex skips files without wanted urls before parsing', () => {
  const root = makeTmpRoot('dcov-v8idx-', {
    [GATE_MJS]: 'const a = 1;\n',
    'scripts/other.mjs': 'const b = 2;\n',
  });
  const dir = path.join(root, 'coverage', 'v8-scripts');
  const wantedAbs = path.join(root, 'scripts', 'gate.mjs');
  const wantedHref = pathToFileURL(wantedAbs).href;
  writeTree(root, {
    'coverage/v8-scripts/good.json': JSON.stringify([
      {
        url: wantedHref,
        functions: [{ ranges: [{ startOffset: 0, endOffset: 12, count: 1 }] }],
      },
    ]),
    // Malformed and lacks the wanted url -> skipped without JSON.parse.
    'coverage/v8-scripts/bad.json': '{not json',
    // Valid JSON covering only an unwanted file -> parsed, entry dropped.
    'coverage/v8-scripts/other.json': JSON.stringify([
      {
        url: pathToFileURL(path.join(root, 'scripts', 'other.mjs')).href,
        functions: [{ ranges: [{ startOffset: 0, endOffset: 12, count: 1 }] }],
      },
    ]),
  });
  const index = v8CoverageIndex(dir, {
    hrefs: new Set([wantedHref]),
    abs: new Set([wantedAbs]),
  });
  assert.deepEqual([...index.keys()], [wantedAbs]);
});

test('v8Summaries with a wanted set only summarizes wanted files', () => {
  const root = makeTmpRoot('dcov-v8scope-', {
    [GATE_MJS]: 'const a = 1;\nconst b = 2;\n',
    'scripts/other.mjs': 'const c = 3;\n',
  });
  const index = new Map([
    [
      path.join(root, 'scripts', 'gate.mjs'),
      [[{ start: 0, end: 30, count: 1 }]],
    ],
    [
      path.join(root, 'scripts', 'other.mjs'),
      [[{ start: 0, end: 12, count: 1 }]],
    ],
  ]);
  const summaries = v8Summaries(root, index, new Set([GATE_MJS]));
  assert.deepEqual([...summaries.keys()], [GATE_MJS]);
});

test('v8Summaries maps absolute V8 paths to repo-relative line summaries', () => {
  const root = makeTmpRoot('dcov-v8sum-', {
    [GATE_MJS]: 'const a = 1;\nconst b = 2;\n',
  });
  const abs = path.join(root, 'scripts', 'gate.mjs');
  const index = new Map();
  // Fake index entries directly: whole-file range count=1.
  index.set(abs, [[{ start: 0, end: 30, count: 1 }]]);
  const summaries = v8Summaries(root, index);
  const entry = summaries.get(GATE_MJS);
  assert.ok(entry);
  assert.equal(entry.branches, null);
  assert.equal(entry.lines.total, 2);
  assert.equal(entry.lines.covered, 2);
});

test('buildBaseline emits sorted target files with deterministic shape', () => {
  const root = makeTmpRoot('dcov-bl-', {});
  const istanbul = new Map([
    [A_TS, summary([8, 10], [4, 5])],
    ['apps/demo/src/z.ts', summary([1, 1])],
    ['apps/demo/src/a.spec.ts', summary([1, 1])], // not a target
  ]);
  const v8 = new Map([[GATE_MJS, summary([3, 4])]]);
  const baseline = buildBaseline(root, istanbul, v8);
  assert.equal(baseline.version, 1);
  assert.deepEqual(
    Object.keys(baseline.files),
    [A_TS, 'apps/demo/src/z.ts', GATE_MJS].toSorted(),
  );
  assert.deepEqual(baseline.files[A_TS], {
    lines: { covered: 8, total: 10 },
    branches: { covered: 4, total: 5 },
  });
  assert.deepEqual(baseline.files[GATE_MJS], {
    lines: { covered: 3, total: 4 },
  });
});

test('loadBaseline returns null for missing or malformed files', () => {
  const root = makeTmpRoot('dcov-lb-', {});
  assert.equal(loadBaseline(root), null);
  writeTree(root, { '.coverage-baseline.json': '{bad json' });
  assert.equal(loadBaseline(root), null);
  writeTree(root, {
    '.coverage-baseline.json': JSON.stringify({ version: 2, files: {} }),
  });
  assert.equal(loadBaseline(root), null);
  writeTree(root, {
    '.coverage-baseline.json': JSON.stringify({
      version: 1,
      files: { [A_TS]: { lines: { covered: 1, total: 2 } } },
    }),
  });
  assert.deepEqual(loadBaseline(root), {
    [A_TS]: { lines: { covered: 1, total: 2 } },
  });
});

test('summarizeHits converts exec/covered sets to counts', () => {
  const out = summarizeHits({
    exec: new Set([1, 2, 3]),
    covered: new Set([1, 3]),
  });
  assert.deepEqual(out, {
    lines: { covered: 2, total: 3 },
    branches: null,
  });
});
