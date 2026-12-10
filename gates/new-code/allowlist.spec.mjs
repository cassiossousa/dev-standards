// Tests for scripts/new-code/allowlist.mjs - run with
// `node --test scripts/new-code/allowlist.spec.mjs`.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  ALLOWLIST_CATEGORIES,
  allowlistEntryAppliesTo,
  allowlistMatches,
  parseAllowlist,
} from './allowlist.mjs';

const TARGET = 'scripts/foo.mjs';
const ALLOWLIST_FILE = '.regression-gate-allowlist.json';
const FILE_X = 'scripts/x.mjs';
const FILE_Y = 'scripts/y.mjs';
const INVALID_JSON_ERROR = `${ALLOWLIST_FILE}: invalid JSON`;
const NON_ARRAY_ERROR = `${ALLOWLIST_FILE}: must be a JSON array`;
const DIFF_COVERAGE_SCOPE = 'diff-coverage';
const TEST_MAPPING_SCOPE = 'test-mapping';
const CATEGORY = 'entrypoint';

function withRoot(fn) {
  const root = mkdtempSync(path.join(tmpdir(), 'allowlist-'));
  try {
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('allowlistMatches matches exact paths and directory prefixes', () => {
  assert.equal(allowlistMatches(TARGET, TARGET), true);
  assert.equal(allowlistMatches(TARGET, 'scripts/'), true);
  assert.equal(allowlistMatches(TARGET, 'other/'), false);
  assert.equal(allowlistMatches(TARGET, 'scripts'), false);
});

test('parseAllowlist returns empty when the file is absent', () => {
  withRoot((root) => {
    assert.deepEqual(parseAllowlist(root), { entries: [], errors: [] });
  });
});

test('parseAllowlist reads and trims valid entries', () => {
  withRoot((root) => {
    writeFileSync(
      path.join(root, ALLOWLIST_FILE),
      JSON.stringify([
        { path: ` ${FILE_X} `, reason: ' because ', category: CATEGORY },
        {
          path: FILE_Y,
          reason: 'coverage unavailable',
          scope: DIFF_COVERAGE_SCOPE,
          category: 'covered-elsewhere',
        },
      ]),
    );
    const { entries, errors } = parseAllowlist(root);
    assert.deepEqual(errors, []);
    assert.deepEqual(entries, [
      { path: FILE_X, reason: 'because', category: CATEGORY },
      {
        path: FILE_Y,
        reason: 'coverage unavailable',
        scope: DIFF_COVERAGE_SCOPE,
        category: 'covered-elsewhere',
      },
    ]);
  });
});

test('scoped entries apply only to their gate while unscoped entries stay shared', () => {
  const diffCoverage = {
    path: TARGET,
    reason: 'no coverage artifact',
    scope: DIFF_COVERAGE_SCOPE,
    category: CATEGORY,
  };
  const testMapping = {
    path: TARGET,
    reason: 'no mapped spec',
    scope: TEST_MAPPING_SCOPE,
    category: CATEGORY,
  };
  const unscoped = {
    path: TARGET,
    reason: 'shared exception',
    category: CATEGORY,
  };

  assert.equal(
    allowlistEntryAppliesTo(diffCoverage, DIFF_COVERAGE_SCOPE),
    true,
  );
  assert.equal(
    allowlistEntryAppliesTo(diffCoverage, TEST_MAPPING_SCOPE),
    false,
  );
  assert.equal(
    allowlistEntryAppliesTo(testMapping, DIFF_COVERAGE_SCOPE),
    false,
  );
  assert.equal(allowlistEntryAppliesTo(testMapping, TEST_MAPPING_SCOPE), true);
  assert.equal(allowlistEntryAppliesTo(unscoped, DIFF_COVERAGE_SCOPE), true);
  assert.equal(allowlistEntryAppliesTo(unscoped, TEST_MAPPING_SCOPE), true);
});

test('parseAllowlist rejects malformed scopes', () => {
  withRoot((root) => {
    writeFileSync(
      path.join(root, ALLOWLIST_FILE),
      JSON.stringify([
        {
          path: TARGET,
          reason: 'unknown scope',
          scope: 'coverage',
          category: CATEGORY,
        },
      ]),
    );
    const { entries, errors } = parseAllowlist(root);
    assert.deepEqual(entries, []);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /entry 0 has invalid "scope"/);
  });
});

test('parseAllowlist rejects unknown categories', () => {
  withRoot((root) => {
    writeFileSync(
      path.join(root, ALLOWLIST_FILE),
      JSON.stringify([
        { path: TARGET, reason: 'r', category: 'whatever' },
        { path: TARGET, reason: 'r', category: 'covered-elsewhere' },
      ]),
    );
    const { entries, errors } = parseAllowlist(root);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].category, 'covered-elsewhere');
    assert.equal(errors.length, 1);
    assert.match(errors[0], /entry 0 has invalid "category"/);
    assert.ok(ALLOWLIST_CATEGORIES.includes('entrypoint'));
  });
});

test('parseAllowlist rejects invalid JSON and non-array roots', () => {
  withRoot((root) => {
    const file = path.join(root, ALLOWLIST_FILE);
    writeFileSync(file, '{not json');
    assert.deepEqual(parseAllowlist(root).errors, [INVALID_JSON_ERROR]);
    writeFileSync(file, '{"a":1}');
    assert.deepEqual(parseAllowlist(root).errors, [NON_ARRAY_ERROR]);
  });
});

test('parseAllowlist flags entries missing path, reason, or category', () => {
  withRoot((root) => {
    writeFileSync(
      path.join(root, ALLOWLIST_FILE),
      JSON.stringify([
        { path: 'x', reason: 'r' },
        { path: 'x', category: CATEGORY },
        { reason: 'y', category: CATEGORY },
        { path: 'x', reason: 'r', category: '' },
        'junk',
        null,
      ]),
    );
    const { entries, errors } = parseAllowlist(root);
    assert.equal(entries.length, 0);
    assert.equal(errors.length, 6);
    assert.match(errors[0], /needs non-empty "path", "reason", and "category"/);
  });
});
