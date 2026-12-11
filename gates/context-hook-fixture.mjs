// Shared fixture helpers for the context-hook specs: each case builds a
// fixture project dir with .agents/context/ and drives the hook with a
// stdin JSON payload, asserting on stdout/exit code/filesystem.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gitEnv, parseHookStdout, runHookProcess } from './spec-helpers.mjs';

export const SCRIPT = join(
  dirname(fileURLToPath(import.meta.url)),
  'context-hook.mjs',
);

export function makeProject({ withContext = true, withIndex = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ctx-hook-'));
  if (withContext) {
    mkdirSync(join(dir, '.agents', 'context'), { recursive: true });
    if (withIndex) {
      writeFileSync(
        join(dir, '.agents', 'context', 'index.md'),
        '# Index\n\n| file | area |\n|---|---|\n| jobs.md | jobs |\n',
      );
      writeFileSync(
        join(dir, '.agents', 'context', 'jobs.md'),
        '---\narea: jobs\nlast-reviewed: deadbeefdeadbeefdeadbeefdeadbeefdeadbeef\n---\n\n# Jobs\n',
      );
    }
  }
  return dir;
}

function git(dir, args) {
  const res = spawnSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    timeout: 15000,
    env: gitEnv(),
  });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`);
  }
}

// Project inside a real git repo whose only commit is pushed to a local bare
// origin - the state the Stop nudge requires (clean tree, @{u}..HEAD == 0).
export function makeGitProject() {
  const dir = makeProject();
  const originParent = mkdtempSync(join(tmpdir(), 'ctx-origin-'));
  const bare = join(originParent, 'repo.git');
  git(originParent, ['init', '--bare', bare]);
  writeFileSync(join(dir, '.gitignore'), '.agents/context/.runtime/\n');
  git(dir, ['init', '-b', 'main']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'user.name', 'Test']);
  git(dir, ['remote', 'add', 'origin', bare]);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-m', 'init']);
  git(dir, ['push', '-u', 'origin', 'main']);
  return { dir, originParent };
}

export function cleanupGitProject(dir, originParent) {
  rmSync(dir, { recursive: true, force: true });
  rmSync(originParent, { recursive: true, force: true });
}

export function gitCmd(dir, args) {
  git(dir, args);
}

export function runHook(dir, payload, extraEnv = {}) {
  return runHookProcess(SCRIPT, payload, {
    DEVIN_PROJECT_DIR: dir,
    DEVIN_CONTEXT_HOOK: 'global',
    ...extraEnv,
  });
}

export function parseStdout(out) {
  return parseHookStdout(out);
}

export function unsurveyedFlagPath(dir) {
  return join(dir, '.agents', 'context', '.runtime', 'unsurveyed-edits');
}

// Simulates an edit outside .agents/context - sets the unsurveyed-edits flag.
export function editSourceFile(dir) {
  runHook(dir, {
    hook_event_name: 'PostToolUse',
    tool_name: 'edit',
    tool_input: { file_path: join(dir, 'src', 'foo.ts') },
  });
}
