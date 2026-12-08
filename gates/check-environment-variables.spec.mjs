// Tests for scripts/check-environment-variables.mjs - run with
// `node --test scripts/check-environment-variables.spec.mjs`.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  expectGateFail,
  expectGateOk,
  runGateOnTree,
} from './spec-helpers.mjs';

const SCRIPT = 'scripts/check-environment-variables.mjs';

const runGate = (files) => runGateOnTree('env-vars-', SCRIPT, files);

test('pass: referenced var documented in .env.example', () => {
  const result = runGate({
    'apps/demo/.env.example': 'VITE_API_URL=\n',
    'apps/demo/src/index.ts':
      'export const url = import.meta.env.VITE_API_URL;\n',
  });
  expectGateOk(result);
  assert.match(result.stdout, /Env check OK: apps\/demo/);
});

test('pass: undeclared-read direction is owned by eslint-plugin-env-example', () => {
  // The plugin's no-undeclared-env rule fails lint for code-read vars
  // missing from .env.example; this script only keeps the stale-docs
  // direction, so the same fixture must pass here.
  const result = runGate({
    'apps/demo/.env.example': '# nothing documented\n',
    'apps/demo/src/index.ts':
      'export const key = import.meta.env.VITE_SECRET_KEY;\n',
  });
  expectGateOk(result);
});

test('falsification: documented var never referenced fails', () => {
  const result = runGate({
    'apps/demo/.env.example': 'VITE_GONE=\n',
    'apps/demo/src/index.ts': 'export const x = 1;\n',
  });
  expectGateFail(result, /VITE_GONE is documented.*never referenced/);
});

test('pass: vite builtins and spec files are exempt', () => {
  const result = runGate({
    'apps/demo/.env.example': '',
    'apps/demo/src/index.ts':
      'export const dev = import.meta.env.DEV;\nexport const env = process.env.NODE_ENV;\n',
    'apps/demo/src/index.spec.ts':
      'export const testVar = import.meta.env.VITE_ONLY_IN_TESTS;\n',
  });
  expectGateOk(result);
});

test('pass: vite.config.ts assignments are plumbing, not config', () => {
  const result = runGate({
    'apps/demo/.env.example': '',
    'apps/demo/vite.config.ts':
      'process.env.PORTFOLIO_ROOT = "/tmp/x";\nexport default {};\n',
    'apps/demo/src/index.ts': 'export const y = 2;\n',
  });
  expectGateOk(result);
});
