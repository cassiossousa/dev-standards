// Tests for scripts/confirm-allowlist.mjs - run with
// `node --test scripts/confirm-allowlist.spec.mjs`.
import test from 'node:test';
import {
  expectGateFail,
  expectGateOk,
  runGateOnTree,
} from './spec-helpers.mjs';

const SCRIPT = 'scripts/confirm-allowlist.mjs';
const PREFIX = 'reg-allowlist-';

const REAL_SPEC = [
  "import { test } from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { w } from './widget';",
  "test('works', () => {",
  '  assert.equal(w, 1);',
  '});',
  '',
].join('\n');

function allowlist(entries) {
  return { '.regression-gate-allowlist.json': JSON.stringify(entries) };
}

function entry(p, category, extra = {}) {
  return { path: p, reason: 'test fixture', category, ...extra };
}

test('pass: no allowlist file', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    'apps/demo/src/widget.ts': 'export const w = 1;\n',
  });
  expectGateOk(result);
});

test('pass: covered-elsewhere proven by an importing spec', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    'apps/demo/src/feature/widget.ts': 'export const w = 1;\n',
    'apps/demo/src/feature/widget.spec.ts': REAL_SPEC,
    ...allowlist([
      entry('apps/demo/src/feature/widget.ts', 'covered-elsewhere'),
    ]),
  });
  expectGateOk(result);
});

test('falsification: covered-elsewhere without an importing spec fails', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    'apps/demo/src/feature/widget.ts': 'export const w = 1;\n',
    'apps/demo/src/feature/widget.spec.ts':
      "import { test } from 'node:test';\ntest('x', () => {});\n",
    ...allowlist([
      entry('apps/demo/src/feature/widget.ts', 'covered-elsewhere'),
    ]),
  });
  expectGateFail(result, /not reached by any asserting spec/);
});

test('pass: entrypoint proven by index.html reference', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    'apps/demo/index.html':
      '<script type="module" src="/src/main.tsx"></script>\n',
    'apps/demo/src/main.tsx': 'console.log("boot");\n',
    ...allowlist([entry('apps/demo/src/main.tsx', 'entrypoint')]),
  });
  expectGateOk(result);
});

test('falsification: entrypoint deep in feature code fails', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    'apps/demo/index.html': '<script src="/src/main.tsx"></script>\n',
    'apps/demo/src/main.tsx': 'console.log("boot");\n',
    'apps/demo/src/feature/main.tsx': 'export const m = 1;\n',
    ...allowlist([entry('apps/demo/src/feature/main.tsx', 'entrypoint')]),
  });
  expectGateFail(result, /not directly under a src\/ root/);
});

test('falsification: entrypoint basename without src root fails', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    'lib/main.ts': 'export const m = 1;\n',
    ...allowlist([entry('lib/main.ts', 'entrypoint')]),
  });
  expectGateFail(result, /entrypoint/);
});

test('falsification: removed categories are rejected', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    'scripts/mystery.mjs': 'console.log("?");\n',
    ...allowlist([entry('scripts/mystery.mjs', 'manual-ops')]),
  });
  expectGateFail(result, /invalid "category"|unknown category/);
});

test('falsification: stale entry fails', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    'apps/demo/src/real.ts': 'export const r = 1;\n',
    ...allowlist([entry('scripts/gone-forever.mjs', 'covered-elsewhere')]),
  });
  expectGateFail(result, /Stale allowlist entry/);
});

test('falsification: malformed allowlist JSON fails', () => {
  const result = runGateOnTree(PREFIX, SCRIPT, {
    '.regression-gate-allowlist.json': '{not json',
  });
  expectGateFail(result, /malformed|invalid JSON/);
});

// ---- gateConfig exemption proofs (formerly check-gate-exemptions) ----

const GATE_PREFIX = 'gate-exemptions-';

function gateConfigFixture(gateConfig) {
  return {
    'standards.config.json': JSON.stringify({ version: 1, gateConfig }),
  };
}

test('pass: no standards.config.json', () => {
  const result = runGateOnTree(GATE_PREFIX, SCRIPT, {
    'apps/demo/src/widget.ts': 'export const w = 1;\n',
  });
  expectGateOk(result);
});

test('pass: empty gateConfig', () => {
  const result = runGateOnTree(GATE_PREFIX, SCRIPT, gateConfigFixture({}));
  expectGateOk(result);
});

test('falsification: exemptSegments hiding a target file fails', () => {
  const result = runGateOnTree(GATE_PREFIX, SCRIPT, {
    ...gateConfigFixture({ newCodeTests: { exemptSegments: ['feature'] } }),
    'apps/demo/src/feature/widget.ts': 'export const w = 1;\n',
  });
  expectGateFail(result, /hides 1 target file/);
});

test('falsification: exemptSegments matching nothing is stale', () => {
  const result = runGateOnTree(GATE_PREFIX, SCRIPT, {
    ...gateConfigFixture({
      newCodeTests: { exemptSegments: ['nonexistent-dir'] },
    }),
    'apps/demo/src/widget.ts': 'export const w = 1;\n',
  });
  expectGateFail(result, /matches no path in the repo \(stale\)/);
});

test('pass: exemptSegments over a non-source dir', () => {
  const result = runGateOnTree(GATE_PREFIX, SCRIPT, {
    ...gateConfigFixture({ newCodeTests: { exemptSegments: ['fixtures'] } }),
    'apps/demo/src/fixtures/data.json': '{"a":1}\n',
    'apps/demo/src/widget.ts': 'export const w = 1;\n',
  });
  expectGateOk(result);
});

test('falsification: exemptSegments as a path is rejected', () => {
  const result = runGateOnTree(GATE_PREFIX, SCRIPT, {
    ...gateConfigFixture({ newCodeTests: { exemptSegments: ['apps/demo'] } }),
    'apps/demo/src/widget.ts': 'export const w = 1;\n',
  });
  expectGateFail(result, /single path segment/);
});

test('pass: infrastructureScripts owned by a package.json script', () => {
  const result = runGateOnTree(GATE_PREFIX, SCRIPT, {
    ...gateConfigFixture({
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
  const result = runGateOnTree(GATE_PREFIX, SCRIPT, {
    ...gateConfigFixture({
      newCodeTests: { infrastructureScripts: ['ghost.mjs'] },
    }),
    'scripts/other.mjs': 'console.log("other");\n',
  });
  expectGateFail(result, /no script file with this basename/);
});

test('falsification: infrastructureScripts unowned file fails', () => {
  const result = runGateOnTree(GATE_PREFIX, SCRIPT, {
    ...gateConfigFixture({
      newCodeTests: { infrastructureScripts: ['mystery.mjs'] },
    }),
    'scripts/mystery.mjs': 'console.log("?");\n',
  });
  expectGateFail(result, /not referenced by any package.json script/);
});

test('pass: singleProcessGates owned and non-orchestrating', () => {
  const result = runGateOnTree(GATE_PREFIX, SCRIPT, {
    ...gateConfigFixture({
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
  const result = runGateOnTree(GATE_PREFIX, SCRIPT, {
    ...gateConfigFixture({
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
  const result = runGateOnTree(GATE_PREFIX, SCRIPT, {
    ...gateConfigFixture({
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
  const result = runGateOnTree(GATE_PREFIX, SCRIPT, {
    ...gateConfigFixture({
      dependencyVersions: { allowlist: { react: 'peer range forces 18+19' } },
    }),
    'apps/a/package.json': '{"dependencies":{"react":"^18.0.0"}}',
  });
  expectGateOk(result);
});

test('falsification: dependencyVersions.allowlist empty reason fails', () => {
  const result = runGateOnTree(GATE_PREFIX, SCRIPT, {
    ...gateConfigFixture({
      dependencyVersions: { allowlist: { react: '   ' } },
    }),
  });
  expectGateFail(result, /non-empty name and reason/);
});

test('falsification: duplicateCode.ignore matching nothing is stale', () => {
  const result = runGateOnTree(GATE_PREFIX, SCRIPT, {
    ...gateConfigFixture({ duplicateCode: { ignore: ['**/ghost/**'] } }),
    'apps/demo/src/widget.ts': 'export const w = 1;\n',
  });
  expectGateFail(result, /matches no file in the repo \(stale\)/);
});

test('falsification: duplicateCode.ignore matching everything fails', () => {
  const result = runGateOnTree(GATE_PREFIX, SCRIPT, {
    ...gateConfigFixture({ duplicateCode: { ignore: ['**/*'] } }),
    'apps/demo/src/widget.ts': 'export const w = 1;\n',
  });
  expectGateFail(result, /matches every file|entire scan surface/);
});

test('falsification: lintStaged.ignore covering hand source fails', () => {
  const result = runGateOnTree(GATE_PREFIX, SCRIPT, {
    ...gateConfigFixture({ lintStaged: { ignore: ['apps/demo/src'] } }),
    'apps/demo/src/widget.ts': 'export const w = 1;\n',
  });
  expectGateFail(result, /hand-written source/);
});

test('pass: lintStaged.ignore over generated surface', () => {
  const result = runGateOnTree(GATE_PREFIX, SCRIPT, {
    ...gateConfigFixture({ lintStaged: { ignore: ['generated'] } }),
    'apps/demo/src/generated/client.ts':
      '// GENERATED FILE - DO NOT EDIT\nexport const g = 1;\n',
    'apps/demo/src/widget.ts': 'export const w = 1;\n',
  });
  expectGateOk(result);
});

test('falsification: dataLiterals.exemptFragments stale fails', () => {
  const result = runGateOnTree(GATE_PREFIX, SCRIPT, {
    ...gateConfigFixture({
      dataLiterals: { exemptFragments: ['no-such-dir'] },
    }),
    'apps/demo/src/widget.ts': 'export const w = 1;\n',
  });
  expectGateFail(result, /occurs in no repo path \(stale/);
});

test('pass: dataLiterals.exemptFragments matching real paths', () => {
  const result = runGateOnTree(GATE_PREFIX, SCRIPT, {
    ...gateConfigFixture({ dataLiterals: { exemptFragments: ['locales'] } }),
    'apps/demo/src/i18n/locales/en.json': '{"hi":"hello"}\n',
    'apps/demo/src/widget.ts': 'export const w = 1;\n',
  });
  expectGateOk(result);
});

test('falsification: non-array exemption fails', () => {
  const result = runGateOnTree(GATE_PREFIX, SCRIPT, {
    ...gateConfigFixture({ duplicateCode: { ignore: 'not-an-array' } }),
  });
  expectGateFail(result, /must be an array/);
});

test('pass: exemptSegments proven by .gitignore when dir is absent', () => {
  const result = runGateOnTree(GATE_PREFIX, SCRIPT, {
    ...gateConfigFixture({ newCodeTests: { exemptSegments: ['reports'] } }),
    '.gitignore': 'reports/\n',
    'apps/demo/src/widget.ts': 'export const w = 1;\n',
  });
  expectGateOk(result);
});

test('pass: duplicateCode.ignore proven by .gitignore when output absent', () => {
  const result = runGateOnTree(GATE_PREFIX, SCRIPT, {
    ...gateConfigFixture({ duplicateCode: { ignore: ['**/reports/**'] } }),
    '.gitignore': 'reports/\n',
    'apps/demo/src/widget.ts': 'export const w = 1;\n',
  });
  expectGateOk(result);
});

test('falsification: gitignore evidence does not rescue a hiding segment', () => {
  const result = runGateOnTree(GATE_PREFIX, SCRIPT, {
    ...gateConfigFixture({ newCodeTests: { exemptSegments: ['feature'] } }),
    '.gitignore': 'unrelated-dir/\n',
    'apps/demo/src/feature/widget.ts': 'export const w = 1;\n',
  });
  expectGateFail(result, /hides 1 target file/);
});
