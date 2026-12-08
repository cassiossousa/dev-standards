// Tests for scripts/check-supply-chain.mjs - run with
// `node --test scripts/check-supply-chain.spec.mjs`.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { makeTmpRoot, runScript } from './spec-helpers.mjs';

const SCRIPT = 'scripts/check-supply-chain.mjs';

function lockfileWith(packages) {
  const root = makeTmpRoot('supply-chain-');
  const file = path.join(root, 'package-lock.json');
  writeFileSync(file, JSON.stringify({ packages }), 'utf8');
  return file;
}

const REGISTRY = 'https://registry.npmjs.org/foo/-/foo-1.0.0.tgz';
const INTEGRITY = 'sha512-abc';

function runOnLock(packages) {
  // The script resolves the lockfile from --lockfile; --root is ignored.
  return runScript(process.cwd(), SCRIPT, [
    '--lockfile',
    lockfileWith(packages),
  ]);
}

test('pass: registry tarballs with integrity hashes', () => {
  const result = runOnLock({
    '': { name: 'root' },
    'node_modules/foo': { resolved: REGISTRY, integrity: INTEGRITY },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Supply-chain check OK/);
});

test('falsification: non-registry resolved URL fails', () => {
  const result = runOnLock({
    'node_modules/evil': {
      resolved: 'https://evil.example.com/pkg.tgz',
      integrity: INTEGRITY,
    },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /non-registry URL/);
});

test('falsification: registry tarball without integrity fails', () => {
  const result = runOnLock({
    'node_modules/foo': { resolved: REGISTRY },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing "integrity" hash/);
});

test('pass: workspace links and root entry are not audited', () => {
  const result = runOnLock({
    '': { name: 'root' },
    'apps/demo': { link: true },
    'node_modules/local': { link: true, resolved: 'apps/demo' },
  });
  assert.equal(result.status, 0, result.stderr);
});

test('pass: install-script packages are reported, not failed', () => {
  const result = runOnLock({
    'node_modules/native': {
      resolved: REGISTRY,
      integrity: INTEGRITY,
      hasInstallScript: true,
    },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /install-script: native/);
});
