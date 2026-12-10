// Fixture builders for check-diff-coverage specs: tmp git repos with a
// v1->v2 committed diff plus coverage artifacts (istanbul
// coverage-final.json or V8 JSON under coverage/v8-scripts/) and a
// committed .coverage-baseline.json.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { commitAll, git, makeTmpRoot, writeTree } from './spec-helpers.mjs';

export { commitAll, git };

const A_TS = 'apps/demo/src/a.ts';
const A_V1 = 'export const x = 1;\n';
const A_V2 = 'export const x = 1;\nexport const y = 2;\n';

// One statement per line; `lineHits[i]` is the hit count for line i+1.
// `branchPaths` is an array of hit-count arrays - each inner array is one
// branchMap entry's per-location counts.
export function istanbulEntry(lineHits, branchPaths = []) {
  const statementMap = {};
  const s = {};
  lineHits.forEach((count, i) => {
    statementMap[i] = {
      start: { line: i + 1, column: 0 },
      end: { line: i + 1, column: 10 },
    };
    s[i] = count;
  });
  const branchMap = {};
  const b = {};
  branchPaths.forEach((counts, i) => {
    branchMap[i] = {
      loc: { start: { line: 1, column: 0 }, end: { line: 1, column: 5 } },
      type: 'if',
      locations: counts.map(() => ({
        start: { line: 1, column: 0 },
        end: { line: 1, column: 5 },
      })),
      line: 1,
    };
    b[i] = counts;
  });
  return { statementMap, s, branchMap, b };
}

// coverage-final.json whose absolute keys point into the fixture tree.
// `files` maps repo-relative paths to istanbulEntry() results.
export function coverageJson(root, files) {
  const out = {};
  for (const [rel, entry] of Object.entries(files)) {
    out[path.join(root, ...rel.split('/'))] = entry;
  }
  return JSON.stringify({ files: out });
}

function initDiffRepo(prefix, v1Files) {
  const root = makeTmpRoot(prefix, v1Files);
  git(root, ['init', '-qb', 'main']);
  commitAll(root, 'v1');
  git(root, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  return root;
}

// v2 modifies a.ts and writes the given istanbul files plus an optional
// baseline document ({version:1, files:{...}}) and extra tree files.
export function makeRepo(
  prefix,
  { v2Files = {}, coverageFiles = {}, baseline = null, extra = {} },
) {
  const root = initDiffRepo(prefix, { [A_TS]: A_V1, ...extra.v1 });
  const tree = { [A_TS]: A_V2, ...v2Files, ...extra.v2 };
  if (Object.keys(coverageFiles).length > 0) {
    tree['apps/demo/coverage/coverage-final.json'] = coverageJson(
      root,
      coverageFiles,
    );
  }
  if (baseline !== null) {
    tree['.coverage-baseline.json'] = JSON.stringify(baseline);
  }
  writeTree(root, tree);
  commitAll(root, 'v2');
  return root;
}

// Convenience: a.ts changed, istanbul artifact present, baseline present.
// Pass baselineEntry=null for "file absent from baseline" (new-file floor).
export function makeBaselineRepo({
  lineHits,
  branchPaths = [],
  baselineEntry,
}) {
  const files = { [A_TS]: istanbulEntry(lineHits, branchPaths) };
  const baseline = {
    version: 1,
    files: baselineEntry ? { [A_TS]: baselineEntry } : {},
  };
  return makeRepo('dcov-base-', { coverageFiles: files, baseline });
}

// Changed scripts/gate.mjs covered through the V8 artifact path.
export function makeV8Repo({ baseline = null } = {}) {
  const root = initDiffRepo('dcov-v8repo-', {
    'scripts/gate.mjs': 'export const g = 1;\n',
  });
  writeTree(root, {
    'scripts/gate.mjs': 'export const g = 1;\nexport const h = 2;\n',
  });
  commitAll(root, 'v2');
  const abs = path.join(root, 'scripts', 'gate.mjs');
  const url = pathToFileURL(abs).href;
  const tree = {
    'coverage/v8-scripts/v8.json': JSON.stringify([
      {
        url,
        functions: [
          {
            ranges: [{ startOffset: 0, endOffset: 1000, count: 1 }],
          },
        ],
      },
    ]),
  };
  if (baseline !== null)
    tree['.coverage-baseline.json'] = JSON.stringify(baseline);
  writeTree(root, tree);
  return root;
}
