// Tests for scripts/check-test-only-exports.mjs - run with
// `node --test scripts/check-test-only-exports.spec.mjs`.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  expectGateFail,
  expectGateOk,
  runGateOnTree,
} from './spec-helpers.mjs';

const SCRIPT = 'scripts/check-test-only-exports.mjs';

const runGate = (files, args) => runGateOnTree('tso-', SCRIPT, files, args);

const PROD = 'apps/demo/src/feature.ts';
const SPEC = 'apps/demo/src/feature.spec.ts';

test('pass: export consumed by a production importer', () => {
  const result = runGate({
    [PROD]: 'export const answer = 42;\n',
    'apps/demo/src/consumer.ts':
      "import { answer } from './feature';\nconsole.log(answer);\n",
    [SPEC]: "import { answer } from './feature';\nexport const s = answer;\n",
  });
  expectGateOk(result);
});

test('falsification: export consumed only by a spec fails', () => {
  const result = runGate({
    [PROD]: 'export const answer = 42;\n',
    [SPEC]: "import { answer } from './feature';\nconsole.log(answer);\n",
  });
  expectGateFail(result, /feature\.ts: export 'answer'/);
  assert.match(result.stderr, /feature\.spec\.ts/);
});

test('falsification: e2e and testkit consumers are test-scope', () => {
  const result = runGate({
    [PROD]: 'export const answer = 42;\n',
    'apps/demo/e2e/smoke.spec.ts':
      "import { answer } from '../src/feature';\nconsole.log(answer);\n",
    'apps/demo/src/testkit/helper.ts':
      "import { answer } from '../feature';\nexport const h = answer;\n",
  });
  expectGateFail(result, /feature\.ts: export 'answer'/);
});

test('pass: re-export chain keeps leaf exports alive', () => {
  const result = runGate({
    'apps/demo/src/impl.ts': 'export const answer = 42;\n',
    'apps/demo/src/barrel.ts': "export { answer } from './impl';\n",
    'apps/demo/src/consumer.ts':
      "import { answer } from './barrel';\nconsole.log(answer);\n",
  });
  expectGateOk(result);
});

test('falsification: dead re-export chain fails at the leaf', () => {
  const result = runGate({
    'apps/demo/src/impl.ts': 'export const answer = 42;\n',
    'apps/demo/src/barrel.ts': "export { answer } from './impl';\n",
    [SPEC]: "import { answer } from './barrel';\nconsole.log(answer);\n",
  });
  expectGateFail(result, /impl\.ts: export 'answer'/);
  expectGateFail(result, /barrel\.ts: export 'answer'/);
});

test('pass: export * propagates only the imported names to leaves', () => {
  const result = runGate({
    'apps/demo/src/impl.ts':
      'export const answer = 42;\nexport const other = 1;\n',
    'apps/demo/src/barrel.ts': "export * from './impl';\n",
    'apps/demo/src/consumer.ts':
      "import { answer } from './barrel';\nconsole.log(answer);\n",
  });
  // `answer` is used through the star re-export; `other` is not imported
  // anywhere and must still be flagged.
  expectGateFail(result, /impl\.ts: export 'other'/);
  assert.doesNotMatch(result.stderr, /impl\.ts: export 'answer'/);
});

test('pass: namespace import marks every export used', () => {
  const result = runGate({
    [PROD]: 'export const a = 1;\nexport const b = 2;\n',
    'apps/demo/src/consumer.ts':
      "import * as feature from './feature';\nconsole.log(feature.a);\n",
  });
  expectGateOk(result);
});

test('pass: default export consumed by prod', () => {
  const result = runGate({
    'apps/demo/src/widget.tsx':
      'export default function Widget() { return null; }\n',
    'apps/demo/src/main.tsx':
      "import Widget from './widget';\nconsole.log(Widget);\n",
  });
  expectGateOk(result);
});

test('type-only export used only by specs warns but does not fail', () => {
  const result = runGate({
    [PROD]: 'export interface Shape { x: number }\n',
    [SPEC]:
      "import type { Shape } from './feature';\nconst s: Shape = { x: 1 };\n",
  });
  expectGateOk(result);
  assert.match(result.stderr, /non-blocking finding/);
  assert.match(result.stderr, /feature\.ts: export 'Shape'.*type-only/);
});

test('pass: _testOnly-prefixed export used only by specs', () => {
  const result = runGate({
    [PROD]: 'export function _testOnlyReset() { return 1; }\n',
    [SPEC]:
      "import { _testOnlyReset } from './feature';\nconsole.log(_testOnlyReset());\n",
  });
  expectGateOk(result);
});

test('pass: @testOnly JSDoc export used only by specs', () => {
  const result = runGate({
    [PROD]:
      '/** @testOnly harness hook */\nexport function resetCache() { return 1; }\n',
    [SPEC]:
      "import { resetCache } from './feature';\nconsole.log(resetCache());\n",
  });
  expectGateOk(result);
});

test('warn: @internal export consumed only by tests', () => {
  const result = runGate({
    [PROD]: '/** @internal package seam */\nexport const seam = 1;\n',
    [SPEC]: "import { seam } from './feature';\nconsole.log(seam);\n",
  });
  expectGateOk(result);
  assert.match(result.stderr, /internal consumed only by tests/);
});

test('pass: @internal export consumed by production and tests', () => {
  const result = runGate({
    [PROD]: '/** @internal package seam */\nexport const seam = 1;\n',
    'apps/demo/src/consumer.ts':
      "import { seam } from './feature';\nconsole.log(seam);\n",
    [SPEC]: "import { seam } from './feature';\nconsole.log(seam);\n",
  });
  expectGateOk(result);
});

test('falsification: marked export imported by production fails', () => {
  const result = runGate({
    [PROD]:
      '/** @testOnly harness hook */\nexport function resetCache() { return 1; }\n',
    'apps/demo/src/consumer.ts':
      "import { resetCache } from './feature';\nconsole.log(resetCache());\n",
  });
  expectGateFail(result, /marked test-only but production-reachable/);
});

test('pass: testOnlyExports.allow exempts a reviewed contract export', () => {
  const result = runGate({
    'standards.config.json': JSON.stringify({
      gateConfig: {
        testOnlyExports: { allow: ['apps/demo/src/feature.ts::answer'] },
      },
    }),
    [PROD]: 'export const answer = 42;\n',
    [SPEC]: "import { answer } from './feature';\nconsole.log(answer);\n",
  });
  expectGateOk(result);
});

test('colocated test importers are annotated in the report', () => {
  const result = runGate({
    [PROD]: 'export const answer = 42;\n',
    [SPEC]: "import { answer } from './feature';\nconsole.log(answer);\n",
  });
  expectGateFail(result, /export 'answer'/);
  assert.match(result.stderr, /colocated/);
});

test('pass: tsconfig paths alias resolves to source', () => {
  const result = runGate({
    'apps/demo/tsconfig.json': JSON.stringify({
      compilerOptions: { baseUrl: '.', paths: { '@/*': ['./src/*'] } },
    }),
    [PROD]: 'export const answer = 42;\n',
    'apps/demo/src/consumer.ts':
      "import { answer } from '@/feature';\nconsole.log(answer);\n",
  });
  expectGateOk(result);
});

test('reportOnly config prints violations but exits 0', () => {
  const result = runGate({
    'standards.config.json': JSON.stringify({
      gateConfig: { testOnlyExports: { reportOnly: true } },
    }),
    [PROD]: 'export const answer = 42;\n',
    [SPEC]: "import { answer } from './feature';\nconsole.log(answer);\n",
  });
  expectGateOk(result);
  assert.match(result.stdout + result.stderr, /export 'answer'/);
});

test('--exports-under scopes the violation report', () => {
  const result = runGate(
    {
      [PROD]: 'export const answer = 42;\n',
      [SPEC]: "import { answer } from './feature';\nconsole.log(answer);\n",
      'apps/other/src/thing.ts': 'export const t = 1;\n',
      'apps/other/src/thing.spec.ts':
        "import { t } from './thing';\nconsole.log(t);\n",
    },
    ['--exports-under=apps/demo/'],
  );
  expectGateFail(result, /feature\.ts/);
  assert.doesNotMatch(result.stderr, /thing\.ts/);
});
