// Tests for scripts/check-gate-exemptions.mjs - run with
// `node --test scripts/check-gate-exemptions.spec.mjs`.
import test from 'node:test';
import {
  expectGateFail,
  expectGateOk,
  runGateOnTree,
} from './spec-helpers.mjs';

const SCRIPT = 'scripts/check-gate-exemptions.mjs';
const PREFIX = 'gate-exemptions-';

function config(gateConfig) {
  return {
    'standards.config.json': JSON.stringify({ version: 1, gateConfig }),
  };
}

test('pass: no standards.config.json', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    'apps/demo/src/widget.ts': 'export const w = 1;\n',
  });
  expectGateOk(result);
});

test('pass: empty gateConfig', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, config({}));
  expectGateOk(result);
});

test('falsification: exemptSegments hiding a target file fails', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    ...config({ newCodeTests: { exemptSegments: ['feature'] } }),
    'apps/demo/src/feature/widget.ts': 'export const w = 1;\n',
  });
  expectGateFail(result, /hides 1 target file/);
});

test('falsification: exemptSegments matching nothing is stale', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    ...config({ newCodeTests: { exemptSegments: ['nonexistent-dir'] } }),
    'apps/demo/src/widget.ts': 'export const w = 1;\n',
  });
  expectGateFail(result, /matches no path in the repo \(stale\)/);
});

test('pass: exemptSegments over a non-source dir', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    ...config({ newCodeTests: { exemptSegments: ['fixtures'] } }),
    'apps/demo/src/fixtures/data.json': '{"a":1}\n',
    'apps/demo/src/widget.ts': 'export const w = 1;\n',
  });
  expectGateOk(result);
});

test('falsification: exemptSegments as a path is rejected', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    ...config({ newCodeTests: { exemptSegments: ['apps/demo'] } }),
    'apps/demo/src/widget.ts': 'export const w = 1;\n',
  });
  expectGateFail(result, /single path segment/);
});

test('pass: infrastructureScripts owned by a package.json script', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    ...config({
      newCodeTests: { infrastructureScripts: ['check-env.mjs'] },
    }),
    'package.json': JSON.stringify({
      scripts: { 'check:env': 'node scripts/check-env.mjs' },
    }),
    'scripts/check-env.mjs': 'console.log("env");\n',
  });
  expectGateOk(result);
});

test('falsification: infrastructureScripts orphan fails', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    ...config({
      newCodeTests: { infrastructureScripts: ['ghost.mjs'] },
    }),
    'scripts/other.mjs': 'console.log("other");\n',
  });
  expectGateFail(result, /no script file with this basename/);
});

test('falsification: infrastructureScripts unowned file fails', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    ...config({
      newCodeTests: { infrastructureScripts: ['mystery.mjs'] },
    }),
    'scripts/mystery.mjs': 'console.log("?");\n',
  });
  expectGateFail(result, /not referenced by any package.json script/);
});

test('pass: singleProcessGates owned and non-orchestrating', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    ...config({
      scriptOrchestration: {
        singleProcessGates: ['scripts/check-manual.mjs'],
      },
    }),
    'package.json': JSON.stringify({
      scripts: { 'check:manual': 'node scripts/check-manual.mjs' },
    }),
    'scripts/check-manual.mjs': 'console.log("manual");\n',
  });
  expectGateOk(result);
});

test('pass: singleProcessGates may live in a workspace scripts dir', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    ...config({
      scriptOrchestration: {
        singleProcessGates: ['apps/demo/scripts/check-manual.mjs'],
      },
    }),
    'package.json': JSON.stringify({
      scripts: { 'check:manual': 'node apps/demo/scripts/check-manual.mjs' },
    }),
    'apps/demo/scripts/check-manual.mjs': 'console.log("manual");\n',
  });
  expectGateOk(result);
});

test('falsification: singleProcessGate that orchestrates fails', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    ...config({
      scriptOrchestration: {
        singleProcessGates: ['scripts/check-wrap.mjs'],
      },
    }),
    'package.json': JSON.stringify({
      scripts: { 'check:wrap': 'node scripts/check-wrap.mjs' },
    }),
    'scripts/check-wrap.mjs':
      "import { run } from './script-orchestrator.mjs';\nrun();\n",
  });
  expectGateFail(result, /orchestrates other gates/);
});

test('pass: dependencyVersions.allowlist shape is valid', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    ...config({
      dependencyVersions: { allowlist: { react: 'peer range forces 18+19' } },
    }),
    'apps/a/package.json': '{"dependencies":{"react":"^18.0.0"}}',
  });
  expectGateOk(result);
});

test('falsification: dependencyVersions.allowlist empty reason fails', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    ...config({
      dependencyVersions: { allowlist: { react: '   ' } },
    }),
  });
  expectGateFail(result, /non-empty name and reason/);
});

test('falsification: duplicateCode.ignore matching nothing is stale', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    ...config({ duplicateCode: { ignore: ['**/ghost/**'] } }),
    'apps/demo/src/widget.ts': 'export const w = 1;\n',
  });
  expectGateFail(result, /matches no file in the repo \(stale\)/);
});

test('falsification: duplicateCode.ignore matching everything fails', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    ...config({ duplicateCode: { ignore: ['**/*'] } }),
    'apps/demo/src/widget.ts': 'export const w = 1;\n',
  });
  expectGateFail(result, /matches every file|entire scan surface/);
});

test('falsification: lintStaged.ignore covering hand source fails', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    ...config({ lintStaged: { ignore: ['apps/demo/src'] } }),
    'apps/demo/src/widget.ts': 'export const w = 1;\n',
  });
  expectGateFail(result, /hand-written source/);
});

test('pass: lintStaged.ignore over generated surface', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    ...config({ lintStaged: { ignore: ['generated'] } }),
    'apps/demo/src/generated/client.ts':
      '// GENERATED FILE - DO NOT EDIT\nexport const g = 1;\n',
    'apps/demo/src/widget.ts': 'export const w = 1;\n',
  });
  expectGateOk(result);
});

test('falsification: dataLiterals.exemptFragments stale fails', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    ...config({ dataLiterals: { exemptFragments: ['no-such-dir'] } }),
    'apps/demo/src/widget.ts': 'export const w = 1;\n',
  });
  expectGateFail(result, /occurs in no repo path \(stale/);
});

test('pass: dataLiterals.exemptFragments matching real paths', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    ...config({ dataLiterals: { exemptFragments: ['locales'] } }),
    'apps/demo/src/i18n/locales/en.json': '{"hi":"hello"}\n',
    'apps/demo/src/widget.ts': 'export const w = 1;\n',
  });
  expectGateOk(result);
});

test('falsification: non-array exemption fails', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    ...config({ duplicateCode: { ignore: 'not-an-array' } }),
  });
  expectGateFail(result, /must be an array/);
});
