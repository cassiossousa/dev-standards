// Tests for scripts/check-failure-masking.mjs - run with
// `node --test scripts/check-failure-masking.spec.mjs`.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  expectGateFail,
  expectGateOk,
  runGateOnTree,
} from './spec-helpers.mjs';

const SCRIPT = 'scripts/check-failure-masking.mjs';

const runGate = (files) => runGateOnTree('failure-masking-', SCRIPT, files);

test('pass: clean tree with handled-failure shapes', () => {
  const result = runGate({
    '.github/workflows/ci.yml':
      'jobs:\n  x:\n    steps:\n      - run: cmd || handle_failure\n',
    'scripts/deploy.sh': 'if ! git diff; then changed=""; fi\nset -e\n',
    'package.json': '{"scripts":{"build":"vite build"}}',
    'apps/web/index.html':
      '<script>try { x(); } catch (e) { console.warn(e); }</script>',
    'docs/guide.md': 'mentions || true and continue-on-error: true freely',
  });
  expectGateOk(result);
  assert.match(result.stdout, /clean/);
});

test('pass: github expressions are masked before scanning', () => {
  const result = runGate({
    '.github/workflows/ci.yml':
      "jobs:\n  x:\n    if: ${{ github.event.x || 'fallback' }}\n",
  });
  expectGateOk(result);
});

test('falsification: continue-on-error: true in workflow', () => {
  const result = runGate({
    '.github/workflows/nightly.yml':
      'jobs:\n  x:\n    continue-on-error: true\n',
  });
  expectGateFail(result, /continueOnError/);
  assert.match(result.stderr, /nightly\.yml:3:5/);
});

test('falsification: workflow run-block masks', () => {
  for (const [code, id] of [
    ['      - run: git fetch || true\n', 'shellMask'],
    ['      - run: cleanup || :\n', 'shellMask'],
    ['      - run: backup || exit 0\n', 'shellMask'],
    ['      - run: |\n          npm test\n          set +e\n', 'setPlusE'],
  ]) {
    const result = runGate({ '.github/workflows/ci.yml': code });
    expectGateFail(result, new RegExp(id));
  }
});

test('falsification: if-no-files-found warn and ignore', () => {
  for (const value of ['warn', 'ignore']) {
    const result = runGate({
      '.github/workflows/ci.yml': `          if-no-files-found: ${value}\n`,
    });
    expectGateFail(result, /ifNoFiles/);
  }
});

test('falsification: shell, hook, makefile, and package.json masks', () => {
  const cases = [
    ['scripts/deploy.sh', 'npm run risky || true\n', 'shellMask'],
    ['scripts/deploy.sh', 'backup || exit 0\n', 'shellMask'],
    ['scripts/deploy.sh', 'job || return 0\n', 'shellMask'],
    ['.husky/pre-push', 'npm run verify\nset +e\n', 'setPlusE'],
    ['Makefile', 'all:\n\tcmd || :\n', 'shellMask'],
    ['package.json', '{"scripts":{"check":"node a.mjs || true"}}', 'shellMask'],
  ];
  for (const [file, code, id] of cases) {
    const result = runGate({ [file]: code });
    expectGateFail(result, new RegExp(id));
    assert.match(result.stderr, new RegExp(file.replaceAll('.', '\\.')));
  }
});

test('falsification: empty inline catch in html', () => {
  const result = runGate({
    'apps/web/index.html': '<script>try { x(); } catch (e) {}</script>',
  });
  expectGateFail(result, /emptyInlineCatch/);
});

test('pass: non-scanned file types and exempt locations', () => {
  const offending = 'cmd || true\nset +e\ncontinue-on-error: true\n';
  const result = runGate({
    'docs/notes.txt': offending,
    '.standards/gates/check-foo.mjs': offending,
    '.venv/Lib/site-packages/pkg/activate.sh': offending,
    '.git/hooks/pre-commit': offending,
    '.husky/_/applypatch-msg': offending,
    'scripts/check-failure-masking.mjs': offending,
    'scripts/check-failure-masking.spec.mjs': offending,
  });
  expectGateOk(result);
});

test('falsification: multiple violations all reported', () => {
  const result = runGate({
    '.github/workflows/a.yml': 'x: continue-on-error: true\n',
    '.github/workflows/b.yml': 'x: continue-on-error: true\n',
    'scripts/x.sh': 'cmd || true\n',
  });
  expectGateFail(result);
  assert.match(result.stderr, /a\.yml/);
  assert.match(result.stderr, /b\.yml/);
  assert.match(result.stderr, /x\.sh/);
});
