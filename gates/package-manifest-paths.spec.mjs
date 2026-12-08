import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { packageManifestPaths } from './package-manifest-paths.mjs';

const PACKAGE_MANIFEST = 'package.json';

test('returns root and alphabetized workspace manifests', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'package-manifests-'));
  try {
    writeFileSync(path.join(root, PACKAGE_MANIFEST), '{}');
    assert.deepEqual(packageManifestPaths(root), [
      path.join(root, PACKAGE_MANIFEST),
    ]);

    mkdirSync(path.join(root, 'apps', 'sample-app'), { recursive: true });
    mkdirSync(path.join(root, 'packages', 'ui'), { recursive: true });
    writeFileSync(path.join(root, 'apps', 'README.md'), 'not a workspace');
    assert.deepEqual(packageManifestPaths(root), [
      path.join(root, 'package.json'),
      path.join(root, 'apps', 'sample-app', PACKAGE_MANIFEST),
      path.join(root, 'packages', 'ui', PACKAGE_MANIFEST),
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
