#!/usr/bin/env node
// Runs the scripts/**/*.spec.mjs suite with NODE_V8_COVERAGE pointed at
// coverage/v8-scripts/. The env var propagates to every node process the
// specs spawn (gate scripts under test via spawnSync), so check-diff-
// coverage.mjs sees line hits for both imported modules and CLI runs.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gateConfig } from './gate-config.mjs';
import { resolveRootArg } from './repo-root.mjs';
import { invokedAsScript } from './script-cli.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export function runScriptsCoverage(root = ROOT) {
  const out = path.join(
    root,
    gateConfig().diffCoverage?.v8Dir ?? path.join('coverage', 'v8-scripts'),
  );
  mkdirSync(out, { recursive: true });
  for (const stale of readdirSync(out)) {
    rmSync(path.join(out, stale), { force: true });
  }
  const env = { ...process.env, NODE_V8_COVERAGE: out };
  // A nested `node --test` (e.g. this runner invoked from a spec) inherits
  // the parent's test-runner context and silently runs zero tests.
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  return spawnSync(
    process.execPath,
    ['--test', 'scripts/**/*.spec.mjs', 'orchestrators/*.spec.mjs'],
    { cwd: root, stdio: 'inherit', env },
  );
}

if (invokedAsScript(import.meta.url)) {
  const result = runScriptsCoverage(resolveRootArg());
  process.exitCode = result.status ?? 1;
}
