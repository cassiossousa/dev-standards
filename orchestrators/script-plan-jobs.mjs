import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LONG_RUNNING_JOB_TIMEOUT_MS } from './script-orchestrator.mjs';

// Generic job constructors for consumer-owned script plans. Repo-specific
// scope constants and plan definitions live in the consumer's own
// orchestrators/script-plan-definitions.mjs - this file is vendored, that
// one is not.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE = process.execPath;

export const ESLINT_BIN = ['eslint', 'bin', 'eslint.js'];

export function npmJob(
  name,
  scope,
  workspace,
  npmExecPath = process.env.npm_execpath,
) {
  const command = ['run', name, '--workspace', workspace];
  return {
    id: `${scope}:${name}`,
    name,
    scope,
    argv: npmExecPath
      ? [NODE, npmExecPath, ...command]
      : [process.platform === 'win32' ? 'npm.cmd' : 'npm', ...command],
    cwd: ROOT,
    shell: !npmExecPath && process.platform === 'win32',
    streamOutput: true,
  };
}

export function nodeJob(name, scope, script, args = []) {
  return {
    id: `${scope}:${name}`,
    name,
    scope,
    argv: [NODE, path.join(ROOT, script), ...args],
    cwd: ROOT,
    streamOutput: true,
  };
}

export function toolJob(name, scope, bin, args) {
  const executable = path.join(ROOT, 'node_modules', ...bin);
  if (!existsSync(executable)) {
    throw new Error(`Missing tool entrypoint for ${name}: ${executable}`);
  }
  return {
    id: `${scope}:${name}`,
    name,
    scope,
    argv: [NODE, executable, ...args],
    cwd: ROOT,
    streamOutput: true,
  };
}

export function longRunningJob(job) {
  return { ...job, timeoutMs: LONG_RUNNING_JOB_TIMEOUT_MS };
}
