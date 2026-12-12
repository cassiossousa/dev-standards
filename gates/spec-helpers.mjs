// Shared scaffolding for scripts/*.spec.mjs gate tests: tmp fixture trees
// and spawnSync invocation of the script under test.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gitEnv } from './git-env.mjs';
import { ROOT } from './repo-root.mjs';

export { gitEnv };

// Specs pass consumer-relative script paths ('scripts/check-x.mjs'). Inside
// dev-standards those files live under gates/ instead - resolve whichever
// tree actually contains the script so one spec file serves both layouts.
function scriptFsPath(rel) {
  if (rel.startsWith('scripts/')) {
    const consumerPath = path.join(ROOT, rel);
    if (existsSync(consumerPath)) return consumerPath;
    return path.join(ROOT, 'gates', rel.slice('scripts/'.length));
  }
  return path.join(ROOT, rel);
}

export function makeTmpRoot(prefix, files = {}) {
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  writeTree(root, files);
  return root;
}

export function writeTree(root, files) {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
}

export function runScript(root, scriptRelPath, extraArgs = []) {
  return spawnSync(
    process.execPath,
    [scriptFsPath(scriptRelPath), '--root', root, ...extraArgs],
    { encoding: 'utf8', env: gitEnv() },
  );
}

// Runs a repo script in-place (no --root fixture): for specs that exercise
// the script's real-repo argument handling rather than gate logic.
export function runRepoScript(scriptRelPath, args = [], options = {}) {
  return spawnSync(process.execPath, [scriptFsPath(scriptRelPath), ...args], {
    cwd: options.cwd ?? ROOT,
    encoding: 'utf8',
    env: gitEnv(),
  });
}

// One-call fixture+run for the check-* gate specs: builds a tmp tree from
// `files` and runs `scriptRelPath` against it.
export function runGateOnTree(prefix, scriptRelPath, files, extraArgs = []) {
  return runScript(makeTmpRoot(prefix, files), scriptRelPath, extraArgs);
}

export function git(root, args) {
  execFileSync('git', args, {
    cwd: root,
    stdio: 'ignore',
    env: gitEnv(),
  });
}

// Tmp dir + `git init` + written files + `git add -A`, for specs whose gate
// shells out to git (ls-files / diff) and only sees tracked paths.
function makeGitRepo(prefix, files) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  git(dir, ['init', '-q']);
  writeTree(dir, files);
  git(dir, ['add', '-A']);
  return dir;
}

// makeGitRepo + guaranteed cleanup; `fn` receives the repo dir.
export function withGitRepo(prefix, files, fn) {
  const dir = makeGitRepo(prefix, files);
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function commitAll(root, message) {
  git(root, ['add', '-A']);
  git(root, [
    '-c',
    'user.email=gate@example.com',
    '-c',
    'user.name=gate',
    'commit',
    '--allow-empty',
    '-qm',
    message,
  ]);
}

// Spawns a hook/gate script with a JSON (or raw string) payload on stdin
// and returns { status, stdout, stderr } - shared by the *-hook specs.
export function runHookProcess(scriptPath, payload, env = {}) {
  const res = spawnSync(process.execPath, [scriptPath], {
    input: typeof payload === 'string' ? payload : JSON.stringify(payload),
    encoding: 'utf8',
    env: gitEnv({ ...process.env, ...env }),
    timeout: 15000,
  });
  return {
    status: res.status,
    stdout: (res.stdout || '').trim(),
    stderr: res.stderr || '',
  };
}

// Hook stdout contract: allows print nothing, blocks print one JSON decision
// object on the first line. Shared parser for the *-hook specs/fixtures.
export function parseHookStdout(stdout) {
  return stdout ? JSON.parse(stdout.split('\n')[0]) : null;
}

export function expectGateOk(result, stderrPattern) {
  assert.equal(result.status, 0, result.stderr);
  if (stderrPattern !== undefined) assert.match(result.stderr, stderrPattern);
}

export function expectGateFail(result, stderrPattern) {
  assert.equal(result.status, 1);
  if (stderrPattern !== undefined) assert.match(result.stderr, stderrPattern);
}
