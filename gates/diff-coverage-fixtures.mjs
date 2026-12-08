// Fixture builders for check-diff-coverage specs: tmp git repos with a
// v1->v2 committed diff plus coverage artifacts (istanbul coverage-final.json
// or V8 JSON under coverage/v8-scripts/).
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { commitAll, git, makeTmpRoot, writeTree } from './spec-helpers.mjs';

export { commitAll, git };

// coverage-final.json whose absolute keys point into the fixture tree.
function coverageJson(root, rel, hits) {
  const absKey = path.join(root, ...rel.split('/'));
  const statementMap = {};
  const s = {};
  hits.forEach((count, i) => {
    statementMap[i] = {
      start: { line: i + 1, column: 0 },
      end: { line: i + 1, column: 10 },
    };
    s[i] = count;
  });
  return JSON.stringify({
    files: { [absKey]: { statementMap, s } },
  });
}

function initDiffRepo(prefix, v1Files) {
  const root = makeTmpRoot(prefix, v1Files);
  git(root, ['init', '-qb', 'main']);
  commitAll(root, 'v1');
  git(root, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  return root;
}

const A_TS = 'apps/demo/src/a.ts';
const A_V1 = 'export const x = 1;\n';
const A_V2 = 'export const x = 1;\nexport const y = 2;\n';

// v2 modifies a.ts (line 2 added) and writes an istanbul artifact covering
// `hits` per line of the NEW file.
export function makeDiffRepo(v2Hits) {
  const root = initDiffRepo('dcov-repo-', { [A_TS]: A_V1 });
  writeTree(root, {
    [A_TS]: A_V2,
    'apps/demo/coverage/coverage-final.json': coverageJson(root, A_TS, v2Hits),
  });
  commitAll(root, 'v2');
  return root;
}

// Changed scripts/gate.mjs covered through the V8 artifact path.
export function makeV8Repo() {
  const root = initDiffRepo('dcov-v8repo-', {
    'scripts/gate.mjs': 'export const g = 1;\n',
  });
  writeTree(root, {
    'scripts/gate.mjs': 'export const g = 1;\nexport const h = 2;\n',
  });
  commitAll(root, 'v2');
  const abs = path.join(root, 'scripts', 'gate.mjs');
  const url = pathToFileURL(abs).href;
  writeTree(root, {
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
  });
  return root;
}

// a.ts changed but the istanbul artifact only covers a different file.
export function makeNoDataRepo() {
  const root = initDiffRepo('dcov-nodata-', { [A_TS]: A_V1 });
  writeTree(root, {
    [A_TS]: A_V2,
    'apps/demo/coverage/coverage-final.json': coverageJson(
      root,
      'apps/demo/src/other.ts',
      [1],
    ),
  });
  commitAll(root, 'v2');
  return root;
}

// a.ts gains only a comment line; the artifact covers line 1, so the diff
// has zero executable changed lines.
export function makeEmptyExecRepo() {
  const root = initDiffRepo('dcov-empty-', { [A_TS]: A_V1 });
  writeTree(root, {
    [A_TS]: `${A_V1}// note\n`,
    'apps/demo/coverage/coverage-final.json': coverageJson(root, A_TS, [1]),
  });
  commitAll(root, 'v2');
  return root;
}
