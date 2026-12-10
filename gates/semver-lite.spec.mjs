// Tests for scripts/semver-lite.mjs - run with
// `node --test scripts/semver-lite.spec.mjs`.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  hasUnsatisfiableResolvedVersion,
  rangeCandidates,
  rangesAreMutuallyExclusive,
  versionSatisfies,
} from './semver-lite.mjs';

test('versionSatisfies handles exact, caret, tilde, and wildcards', () => {
  assert.equal(versionSatisfies('18.3.1', '18.3.1'), true);
  assert.equal(versionSatisfies('18.3.2', '18.3.1'), false);
  assert.equal(versionSatisfies('19.0.0', '^18.3.1'), false);
  assert.equal(versionSatisfies('18.4.0', '^18.3.1'), true);
  assert.equal(versionSatisfies('19.0.0', '^19.3.1'), false);
  assert.equal(versionSatisfies('19.4.0', '^19.3.1'), true);
  assert.equal(versionSatisfies('20.0.0', '^19.3.1'), false);
  assert.equal(versionSatisfies('1.2.9', '~1.2.3'), true);
  assert.equal(versionSatisfies('1.3.0', '~1.2.3'), false);
  assert.equal(versionSatisfies('1.9.9', '1.x'), true);
  assert.equal(versionSatisfies('2.0.0', '1.x'), false);
  assert.equal(versionSatisfies('1.2.5', '1.2.x'), true);
  assert.equal(versionSatisfies('1.3.0', '1.2.x'), false);
  assert.equal(versionSatisfies('9.9.9', '*'), true);
  assert.equal(versionSatisfies('1.0.0', ''), true);
});

test('versionSatisfies handles comparator sets and || unions', () => {
  assert.equal(versionSatisfies('18.3.1', '>=18.0.0 <19.0.0'), true);
  assert.equal(versionSatisfies('19.0.0', '>=18.0.0 <19.0.0'), false);
  assert.equal(versionSatisfies('18.0.0', '^18.0.0 || ^19.0.0'), true);
  assert.equal(versionSatisfies('19.2.0', '^18.0.0 || ^19.0.0'), true);
  assert.equal(versionSatisfies('20.0.0', '^18.0.0 || ^19.0.0'), false);
  assert.equal(versionSatisfies('1.5.0', '>1.0.0 <=2.0.0'), true);
  assert.equal(versionSatisfies('2.0.1', '>1.0.0 <=2.0.0'), false);
});

test('versionSatisfies rejects unparseable ranges instead of passing', () => {
  assert.equal(versionSatisfies('1.0.0', 'latest'), false);
  assert.equal(versionSatisfies('1.0.0', 'workspace:*'), false);
  assert.equal(versionSatisfies('not-a-version', '^1.0.0'), false);
  assert.equal(versionSatisfies('1.0.0', null), false);
});

test('rangesAreMutuallyExclusive detects disjoint and overlapping ranges', () => {
  // Exact pins on different majors can never share a version.
  assert.equal(
    rangesAreMutuallyExclusive(['18.3.1', '^19.3.1'], ['18.3.1', '19.3.1']),
    true,
  );
  // Overlapping caret ranges admit a shared version.
  assert.equal(
    rangesAreMutuallyExclusive(['^18.0.0', '^18.3.0'], ['18.3.1']),
    false,
  );
  // Identical ranges are never mutually exclusive.
  assert.equal(rangesAreMutuallyExclusive(['8.4.1', '8.4.1']), false);
  // Peer-style unions still overlap exact pins on one side only.
  assert.equal(
    rangesAreMutuallyExclusive(
      ['18.3.1', '^19.3.1', '^18.0.0 || ^19.0.0'],
      ['18.3.1', '19.3.1'],
    ),
    true,
  );
});

test('hasUnsatisfiableResolvedVersion finds transitive-only copies', () => {
  // Workspaces pin vite 8; the lock also carries a transitive vite 6.
  assert.equal(
    hasUnsatisfiableResolvedVersion(['8.4.1', '8.4.1'], ['8.4.1', '6.3.5']),
    true,
  );
  // Every resolved version is explained by a declared range.
  assert.equal(
    hasUnsatisfiableResolvedVersion(
      ['^18.0.0', '^19.0.0'],
      ['18.3.1', '19.3.1'],
    ),
    false,
  );
});

test('rangeCandidates probes bounds and resolved versions', () => {
  const candidates = rangeCandidates('^18.0.0 || >=20.0.0', ['19.0.0']);
  assert.ok(candidates.includes('0.0.0'));
  assert.ok(candidates.includes('19.0.0'));
  assert.ok(candidates.includes('18.0.0'));
  assert.ok(candidates.includes('20.0.0'));
});
