// Tests for scripts/check-duplicate-code.mjs - run with
// `node --test scripts/check-duplicate-code.spec.mjs`.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { configFiles, scanPaths } from './check-duplicate-code.mjs';
import {
  expectGateFail,
  expectGateOk,
  makeTmpRoot,
  runScript,
} from './spec-helpers.mjs';

const SCRIPT = 'scripts/check-duplicate-code.mjs';

const CLONED_CONFIG = `import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
});
`;

test('configFiles enumerates workspace-root config files only', () => {
  const root = makeTmpRoot('clones-enum-', {
    'apps/a/playwright.config.ts': 'x',
    'apps/a/jest.config.cjs': 'x',
    'apps/a/src/deep/playwright.config.ts': 'x',
    'apps/b/package.json': '{}',
    'packages/c/stryker.config.mjs': 'x',
    'scripts/plain.ts': 'x',
  });
  const files = configFiles(root).toSorted();
  assert.deepEqual(files, [
    path.join('apps', 'a', 'jest.config.cjs'),
    path.join('apps', 'a', 'playwright.config.ts'),
    path.join('packages', 'c', 'stryker.config.mjs'),
  ]);
});

test('scanPaths includes existing scan dirs and config files', () => {
  const root = makeTmpRoot('clones-paths-', {
    'apps/a/playwright.config.ts': 'x',
    'scripts/helper.mjs': 'x',
  });
  // Explicit dirs keep the spec independent of the repo's own
  // standards.config.json gateConfig.
  const paths = scanPaths(root, ['src', 'scripts', 'e2e']);
  assert.ok(paths.includes(path.join('scripts')));
  assert.ok(!paths.includes('apps/professional-portfolio/src'));
  assert.ok(paths.includes(path.join('apps', 'a', 'playwright.config.ts')));
});

test('falsification: identical config files across workspaces fail', () => {
  const root = makeTmpRoot('clones-fail-', {
    'apps/a/playwright.config.ts': CLONED_CONFIG,
    'apps/b/playwright.config.ts': CLONED_CONFIG,
  });
  const result = runScript(root, SCRIPT);
  expectGateFail(result);
});

test('pass: distinct config files produce no clones', () => {
  const root = makeTmpRoot('clones-pass-', {
    'apps/a/playwright.config.ts': CLONED_CONFIG,
    'apps/b/playwright.config.ts':
      "import { defineConfig } from '@playwright/test';\n\nexport default defineConfig({ testDir: './e2e-smoke', retries: 0 });\n",
  });
  const result = runScript(root, SCRIPT);
  expectGateOk(result);
});
