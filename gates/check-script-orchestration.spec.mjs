// Tests for scripts/check-script-orchestration.mjs - run with
// `node --test scripts/check-script-orchestration.spec.mjs`.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  findOrchestrationViolations,
  orchestratorExecutionViolation,
} from './check-script-orchestration.mjs';

const PACKAGE_JSON = 'package.json';
const SCRIPT_PATH = 'scripts/verify-test.mjs';
const INVALID_ORCHESTRATOR =
  "import { runJob } from '../scripts/script-runner.mjs';\n";
const CHILD_PROCESS_IMPORT =
  "import { spawn } from 'node:child_process';\nspawn('npm');\n";
const INVALID_ORCHESTRATOR_PATH = 'orchestrators/invalid.mjs';

function fixturePackage(root, script, name = 'check-test') {
  writeFileSync(
    path.join(root, PACKAGE_JSON),
    JSON.stringify({
      scripts: { [name]: script },
    }),
  );
  mkdirSync(path.join(root, 'scripts'));
}

function withTempRoot(prefix, run) {
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  try {
    run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function assertGatedScriptDetected(root, scriptPath, source) {
  fixturePackage(root, `node ${scriptPath}`);
  writeFileSync(path.join(root, scriptPath), source);
  assert.ok(findOrchestrationViolations(root).length > 0);
}

test('passes a shared-orchestrator-only fixture', () => {
  withTempRoot('orchestration-pass-', (root) => {
    fixturePackage(root, `node ${SCRIPT_PATH}`);
    writeFileSync(
      path.join(root, SCRIPT_PATH),
      "import '../orchestrators/script-orchestrator.mjs';\n",
    );
    assert.deepEqual(findOrchestrationViolations(root), []);
  });
});

test('repository scan rejects process execution and runner imports in orchestrators', () => {
  withTempRoot('orchestrator-boundary-', (root) => {
    mkdirSync(path.join(root, 'orchestrators'), { recursive: true });
    writeFileSync(
      path.join(root, PACKAGE_JSON),
      JSON.stringify({ scripts: {} }),
    );
    writeFileSync(
      path.join(root, INVALID_ORCHESTRATOR_PATH),
      INVALID_ORCHESTRATOR,
    );
    assert.ok(
      findOrchestrationViolations(root).some((entry) =>
        entry.includes(INVALID_ORCHESTRATOR_PATH),
      ),
    );
  });
});

test('falsifies direct child_process orchestration', () => {
  withTempRoot('orchestration-fail-', (root) => {
    assertGatedScriptDetected(root, SCRIPT_PATH, CHILD_PROCESS_IMPORT);
  });
});

test('falsifies process execution and runner imports in orchestrators', () => {
  assert.match(
    orchestratorExecutionViolation(
      INVALID_ORCHESTRATOR_PATH,
      CHILD_PROCESS_IMPORT,
    ),
    new RegExp(INVALID_ORCHESTRATOR_PATH.replace(/\./g, '\\.')),
  );
  assert.match(
    orchestratorExecutionViolation(
      INVALID_ORCHESTRATOR_PATH,
      "import { runPipeline } from '../scripts/script-runner.mjs';\n",
    ),
    /script-runner/,
  );
});

test('falsifies an orchestrator that imports a runner through a relative path', () => {
  assert.match(
    orchestratorExecutionViolation(
      INVALID_ORCHESTRATOR_PATH,
      INVALID_ORCHESTRATOR,
    ),
    new RegExp(INVALID_ORCHESTRATOR_PATH.replace(/\./g, '\\.')),
  );
});

test('falsifies execFileSync in a gated script', () => {
  withTempRoot('orchestration-execfile-', (root) => {
    assertGatedScriptDetected(
      root,
      'scripts/check-test.mjs',
      "import { execFileSync } from 'node:child_process';\nexecFileSync('npm');\n",
    );
  });
});

test('falsifies direct process orchestration in app and package gates', () => {
  withTempRoot('orchestration-workspaces-', (root) => {
    fixturePackage(root, 'node scripts/root-check.mjs');
    for (const workspace of ['apps/sample-app', 'packages/sample-package']) {
      const directory = path.join(root, workspace);
      mkdirSync(path.join(directory, 'scripts'), { recursive: true });
      writeFileSync(
        path.join(directory, PACKAGE_JSON),
        JSON.stringify({
          name: workspace.replaceAll('/', '-'),
          scripts: { 'check-workspace': 'node scripts/check-workspace.mjs' },
        }),
      );
      writeFileSync(
        path.join(directory, 'scripts', 'check-workspace.mjs'),
        CHILD_PROCESS_IMPORT,
      );
    }

    const violations = findOrchestrationViolations(root);
    assert.ok(violations.some((entry) => entry.includes('apps/sample-app')));
    assert.ok(
      violations.some((entry) => entry.includes('packages/sample-package')),
    );
  });
});

test('falsifies a shell-chained verify package script', () => {
  withTempRoot('orchestration-chain-', (root) => {
    fixturePackage(
      root,
      'node scripts/a.mjs && node scripts/b.mjs',
      'verify-test',
    );
    assert.ok(
      findOrchestrationViolations(root).some((entry) =>
        entry.includes('shell-chained verification script'),
      ),
    );
  });
});
