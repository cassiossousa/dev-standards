// Tests for scripts/check-tree.mjs - run with
// `node --test scripts/check-tree.spec.mjs`.
// CLI tests build throwaway git repos (same pattern as the gate specs in
// apps/job-tracker/src/test/) with their own scripts/tree-rules/.
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  checkWorkspace,
  matchGlob,
  partitionFiles,
  runTreeCheck,
} from './check-tree.mjs';
import { ROOT } from './repo-root.mjs';
import { runRepoScript, withGitRepo } from './spec-helpers.mjs';

const SRC_TS_GLOB = 'src/**/*.ts';
const TINY_TS = 'export {};\n';
const ENV_NAME = '.env.example';

const DEMO_RULE = `export default {
  workspace: 'demo',
  dirs: ['src', 'src/widgets', 'src/widgets/*'],
  files: ['*.md', 'src/**/*.ts'],
  forbid: { dirs: ['utils'], files: [] },
};
`;

function repoWith(files) {
  return {
    'scripts/tree-rules/demo.mjs': DEMO_RULE,
    'scripts/tree-rules/_root.mjs':
      "export default { workspace: '$root', dirs: ['scripts', 'scripts/tree-rules'], files: ['scripts/**/*.mjs'] };\n",
    ...files,
  };
}

const PREFIX = 'tree-check-';

const runGate = (cwd) =>
  runRepoScript('scripts/check-tree.mjs', ['--root', cwd], { cwd });

// --- matchGlob unit cases -------------------------------------------------

test('matchGlob: * stays inside one segment, ** crosses segments', () => {
  assert.equal(matchGlob(SRC_TS_GLOB, 'src/a.ts'), true);
  assert.equal(matchGlob(SRC_TS_GLOB, 'src/deep/nested/a.ts'), true);
  assert.equal(matchGlob('src/*', 'src/a.ts'), true);
  assert.equal(matchGlob('src/*', 'src/deep/a.ts'), false);
  assert.equal(
    matchGlob('entrypoints/*.content.ts', 'entrypoints/x.content.ts'),
    true,
  );
  assert.equal(
    matchGlob('entrypoints/*.content.ts', 'entrypoints/x.ts'),
    false,
  );
  assert.equal(matchGlob('**/*.md', 'a/b/c.md'), true);
  assert.equal(matchGlob('scripts/*.mjs', 'scripts/tree-rules/x.mjs'), false);
});

test('matchGlob: literal dots are not wildcards', () => {
  assert.equal(matchGlob(ENV_NAME, ENV_NAME), true);
  assert.equal(matchGlob(ENV_NAME, 'xenv.example'), false);
});

// --- checkWorkspace unit cases ---------------------------------------------

const rule = {
  workspace: 'demo',
  dirs: ['src', 'src/widgets', 'src/widgets/*'],
  files: ['*.md', SRC_TS_GLOB],
  forbid: { dirs: ['utils'], files: [] },
};

test('checkWorkspace passes a conforming file set', () => {
  const violations = checkWorkspace(rule, [
    'README.md',
    'src/main.ts',
    'src/widgets/card/Card.ts',
  ]);
  assert.deepEqual(violations, []);
});

test('checkWorkspace flags unlisted dirs, files, and forbidden names', () => {
  const violations = checkWorkspace(rule, [
    'src/utils/helpers.ts', // dir 'src/utils' hits the forbid basename list
    'src/rogue.json', // allowed dir, but no files glob matches
    'data.json', // no files glob
  ]);
  const kinds = violations.map((v) => `${v.kind}:${v.path}`);
  assert.ok(kinds.includes('forbid-dir:src/utils'));
  assert.ok(kinds.includes('file:src/rogue.json'));
  assert.ok(kinds.includes('file:data.json'));
});

test('checkWorkspace flags forbidden file basenames before glob checks', () => {
  const banning = {
    ...rule,
    forbid: { dirs: [], files: ['banned.txt'] },
  };
  const violations = checkWorkspace(banning, ['src/banned.txt']);
  assert.deepEqual(violations, [
    { kind: 'forbid-file', path: 'src/banned.txt' },
  ]);
});

test('partitionFiles: workspace prefixes claim, $root takes the rest', () => {
  const rules = [
    { workspace: 'apps/a' },
    { workspace: 'apps/b' },
    { workspace: '$root' },
  ];
  const claims = partitionFiles(
    ['apps/a/x.ts', 'apps/b/y.ts', 'README.md', 'scripts/z.mjs'],
    rules,
  );
  assert.deepEqual(claims.get('apps/a'), ['x.ts']);
  assert.deepEqual(claims.get('apps/b'), ['y.ts']);
  assert.deepEqual(claims.get('$root'), ['README.md', 'scripts/z.mjs']);
});

// --- CLI tests --------------------------------------------------------------

test('pass: conforming fixture tree exits 0', () => {
  withGitRepo(
    PREFIX,
    repoWith({
      'demo/README.md': '# demo\n',
      'demo/src/main.ts': TINY_TS,
    }),
    (dir) => {
      const result = runGate(dir);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /Tree check OK/);
    },
  );
});

test('falsification: file in an unlisted directory fails', () => {
  withGitRepo(
    PREFIX,
    repoWith({ 'demo/src/rogue/nested/x.ts': TINY_TS }),
    (dir) => {
      const result = runGate(dir);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /src\/rogue/);
      assert.match(result.stderr, /tree violation/);
    },
  );
});

test('falsification: wrong file shape fails even in an allowed dir', () => {
  withGitRepo(PREFIX, repoWith({ 'demo/src/data.json': '{}\n' }), (dir) => {
    const result = runGate(dir);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /src\/data\.json \(file\)/);
  });
});

test('falsification: forbidden directory name fails', () => {
  withGitRepo(PREFIX, repoWith({ 'demo/src/utils/x.ts': TINY_TS }), (dir) => {
    const result = runGate(dir);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /forbid-dir/);
  });
});

test('falsification: files outside every workspace fall to $root and fail', () => {
  withGitRepo(PREFIX, repoWith({ 'unknown/app/x.ts': TINY_TS }), (dir) => {
    const result = runGate(dir);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /\$root:/);
  });
});

test('pass: untracked files are invisible to the gate', () => {
  withGitRepo(PREFIX, repoWith({ 'demo/src/main.ts': TINY_TS }), (dir) => {
    writeFileSync(path.join(dir, 'demo/src/rogue.ts'), TINY_TS);
    const result = runGate(dir);
    assert.equal(result.status, 0, result.stderr);
  });
});

// Loads every scripts/tree-rules/*.mjs module and runs the engine against
// the real repo - proves the shipped rules parse and the tree stays clean.
// Only consumers own scripts/tree-rules/ - dev-standards has none.
const realTreeTest = existsSync(path.join(ROOT, 'scripts', 'tree-rules'))
  ? test
  : test.skip;
realTreeTest(
  'real tree: all rule modules load and the repo passes',
  async () => {
    const { rules, violations, fileCount } = await runTreeCheck(ROOT);
    assert.ok(rules.length >= 6);
    assert.deepEqual(violations, []);
    assert.ok(fileCount > 0);
  },
);
