// Tests for scripts/check-dependency-versions.mjs - run with
// `node --test scripts/check-dependency-versions.spec.mjs`.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  expectGateFail,
  expectGateOk,
  runGateOnTree,
} from './spec-helpers.mjs';

const SCRIPT = 'scripts/check-dependency-versions.mjs';
const TMP_PREFIX = 'dep-versions-';

const pkg = (deps) => JSON.stringify({ name: 'x', ...deps });

function lockWith(entries) {
  return JSON.stringify({
    name: 'root',
    lockfileVersion: 3,
    packages: { '': { name: 'root' }, ...entries },
  });
}

const twoApps = {
  'package.json': pkg({ workspaces: ['apps/*'] }),
  'apps/a/package.json': pkg({ dependencies: { lodash: '^4.0.0' } }),
  'apps/b/package.json': pkg({ dependencies: { lodash: '^4.0.0' } }),
};

test('pass: shared dep resolves to one version', () => {
  const result = runGateOnTree(TMP_PREFIX, SCRIPT, {
    ...twoApps,
    'package-lock.json': lockWith({
      'node_modules/lodash': { version: '4.17.21' },
    }),
  });
  expectGateOk(result);
  assert.match(result.stdout, /check-dependency-versions: clean/);
});

test('falsification: shared dep with two resolved versions fails', () => {
  const result = runGateOnTree(TMP_PREFIX, SCRIPT, {
    ...twoApps,
    'package-lock.json': lockWith({
      'node_modules/lodash': { version: '4.17.21' },
      'apps/b/node_modules/lodash': { version: '4.17.20' },
    }),
  });
  expectGateFail(result, /lodash: declared in multiple workspaces/);
});

test('pass: single-workspace dep may nest transitive copies', () => {
  const result = runGateOnTree(TMP_PREFIX, SCRIPT, {
    'package.json': pkg({ workspaces: ['apps/*'] }),
    'apps/a/package.json': pkg({ dependencies: { lodash: '^4.0.0' } }),
    'apps/b/package.json': pkg({ dependencies: { react: '^18.0.0' } }),
    'package-lock.json': lockWith({
      'node_modules/lodash': { version: '4.17.21' },
      'node_modules/a/node_modules/lodash': { version: '4.17.20' },
    }),
  });
  expectGateOk(result);
});

const ALLOWLIST_CONFIG = JSON.stringify({
  version: 1,
  gateConfig: {
    dependencyVersions: { allowlist: { react: 'spec exception' } },
  },
});

function allowlistFixture(reactB, lockEntries) {
  return {
    'standards.config.json': ALLOWLIST_CONFIG,
    'package.json': pkg({ workspaces: ['apps/*'] }),
    'apps/a/package.json': pkg({ dependencies: { react: '^18.0.0' } }),
    'apps/b/package.json': pkg({ dependencies: { react: reactB } }),
    'package-lock.json': lockWith(lockEntries),
  };
}

test('pass: allowlisted shared dep is exempt', () => {
  const result = runGateOnTree(
    TMP_PREFIX,
    SCRIPT,
    allowlistFixture('^19.0.0', {
      'node_modules/react': { version: '18.3.1' },
      'apps/b/node_modules/react': { version: '19.3.1' },
    }),
  );
  expectGateOk(result);
});

test('falsification: stale allowlist entry fails', () => {
  // react is allowlisted but only resolves once - the entry is stale.
  const result = runGateOnTree(
    TMP_PREFIX,
    SCRIPT,
    allowlistFixture('^18.0.0', {
      'node_modules/react': { version: '18.3.1' },
    }),
  );
  expectGateFail(result, /Stale ALLOWLIST entries.*react/);
});

test('falsification: allowlist entry without forced duplication fails', () => {
  // Both workspaces declare the same overlapping range and every resolved
  // version satisfies it - the duplicate is NOT provably forced, so the
  // allowlist entry is an unchecked escape hatch and must fail.
  const result = runGateOnTree(
    TMP_PREFIX,
    SCRIPT,
    allowlistFixture('^18.0.0', {
      'node_modules/react': { version: '18.3.1' },
      'apps/b/node_modules/react': { version: '18.2.0' },
    }),
  );
  expectGateFail(result, /not provably forced[\s\S]*react/);
});

test('pass: allowlist proven by an unsatisfiable resolved version', () => {
  // Declared ranges overlap, but the lock carries a nested copy no declared
  // range can satisfy - a transitive duplicate npm could not hoist.
  const result = runGateOnTree(
    TMP_PREFIX,
    SCRIPT,
    allowlistFixture('^18.0.0', {
      'node_modules/react': { version: '18.3.1' },
      'node_modules/other/node_modules/react': { version: '17.0.2' },
    }),
  );
  expectGateOk(result);
});

test('falsification: workspace-nested duplicate is caught', () => {
  const result = runGateOnTree(TMP_PREFIX, SCRIPT, {
    ...twoApps,
    'package-lock.json': lockWith({
      'node_modules/lodash': { version: '4.17.21' },
      'apps/a/node_modules/lodash': { version: '4.17.21' },
      'node_modules/other/node_modules/lodash': { version: '4.17.20' },
    }),
  });
  // same version twice + one different = 2 distinct versions -> fail
  expectGateFail(result, /lodash/);
});
