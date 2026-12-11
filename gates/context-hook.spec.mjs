// Tests for scripts/context-hook.mjs - run with `node --test scripts/context-hook.spec.mjs`.
// Git-backed Stop-hook cases live in context-hook-stop.spec.mjs; fixtures
// are shared via contextHookFixture.mjs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  editSourceFile,
  makeProject,
  parseStdout,
  runHook,
  SCRIPT,
  unsurveyedFlagPath,
} from './context-hook-fixture.mjs';
import { gitEnv } from './spec-helpers.mjs';

test('no-ops silently outside a context project', () => {
  const dir = makeProject({ withContext: false });
  try {
    const r = runHook(dir, {
      hook_event_name: 'SessionStart',
      session_id: 's1',
    });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SessionStart injects index and freshness rows', () => {
  const dir = makeProject();
  try {
    const r = runHook(dir, {
      hook_event_name: 'SessionStart',
      session_id: 's1',
    });
    assert.equal(r.status, 0);
    const out = parseStdout(r.stdout);
    assert.equal(out.hookSpecificOutput.hookEventName, 'SessionStart');
    const ctx = out.hookSpecificOutput.additionalContext;
    assert.match(ctx, /Agent context/);
    assert.match(ctx, /jobs\.md/);
    // fixture dir is not a git repo -> no crash, no behind-count
    assert.doesNotMatch(ctx, /NaN/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('PostCompaction re-injects with its own event name', () => {
  const dir = makeProject();
  try {
    const r = runHook(dir, {
      hook_event_name: 'PostCompaction',
      session_id: 's1',
    });
    const out = parseStdout(r.stdout);
    assert.equal(out.hookSpecificOutput.hookEventName, 'PostCompaction');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('PostToolUse flags writes outside .agents/context only', () => {
  const dir = makeProject();
  try {
    const inside = runHook(dir, {
      hook_event_name: 'PostToolUse',
      tool_name: 'edit',
      tool_input: { file_path: join(dir, '.agents', 'context', 'jobs.md') },
    });
    assert.equal(inside.stdout, '');
    assert.equal(existsSync(unsurveyedFlagPath(dir)), false);

    const outside = runHook(dir, {
      hook_event_name: 'PostToolUse',
      tool_name: 'write',
      tool_input: { file_path: join(dir, 'src', 'foo.ts') },
    });
    assert.equal(outside.status, 0);
    assert.equal(existsSync(unsurveyedFlagPath(dir)), true);

    const readOnly = runHook(dir, {
      hook_event_name: 'PostToolUse',
      tool_name: 'read',
      tool_input: { file_path: join(dir, 'src', 'foo.ts') },
    });
    assert.equal(readOnly.stdout, '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('PostToolUse ignores writes outside the project root', () => {
  const dir = makeProject();
  try {
    // Multi-root sessions fire PostToolUse for every workspace; a sibling
    // repo's edits must not arm THIS project's scout flag.
    const sibling = runHook(dir, {
      hook_event_name: 'PostToolUse',
      tool_name: 'edit',
      tool_input: {
        file_path: join(dir, '..', 'sibling-repo', 'scripts', 'verify.py'),
      },
    });
    assert.equal(sibling.status, 0);
    assert.equal(existsSync(unsurveyedFlagPath(dir)), false);

    // Sanity: a real in-project write still arms the flag afterwards.
    editSourceFile(dir);
    assert.equal(existsSync(unsurveyedFlagPath(dir)), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('UserPromptSubmit is retired - always silent', () => {
  const dir = makeProject();
  try {
    // The per-prompt staleness nag was removed (2026-12): the Stop hook owns
    // the end-of-change scout nudge. The event must produce no output even
    // if a global dispatcher still routes it here.
    const r = runHook(dir, {
      hook_event_name: 'UserPromptSubmit',
      prompt: 'hello',
    });
    assert.equal(r.stdout, '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SessionEnd clears runtime state', () => {
  const dir = makeProject();
  try {
    editSourceFile(dir);
    assert.equal(existsSync(unsurveyedFlagPath(dir)), true);
    runHook(dir, { hook_event_name: 'SessionEnd', session_id: 's1' });
    assert.equal(
      existsSync(join(dir, '.agents', 'context', '.runtime')),
      false,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('defers to global hook when DEVIN_CONTEXT_HOOK is unset and global config exists', () => {
  const dir = makeProject();
  try {
    // Simulate "global installed": point APPDATA at a fixture config containing
    // the context-hook marker, and do NOT set DEVIN_CONTEXT_HOOK.
    const fakeAppData = mkdtempSync(join(tmpdir(), 'ctx-appdata-'));
    mkdirSync(join(fakeAppData, 'devin'), { recursive: true });
    writeFileSync(
      join(fakeAppData, 'devin', 'config.json'),
      JSON.stringify({
        hooks: { Stop: [{ command: 'node context-hook.mjs' }] },
      }),
    );
    const env = {
      ...process.env,
      DEVIN_PROJECT_DIR: dir,
      APPDATA: fakeAppData,
    };
    delete env.DEVIN_CONTEXT_HOOK;
    const res = spawnSync(process.execPath, [SCRIPT], {
      input: JSON.stringify({
        hook_event_name: 'SessionStart',
        session_id: 's1',
      }),
      encoding: 'utf8',
      env: gitEnv(env),
      timeout: 15000,
    });
    assert.equal(res.status, 0);
    // With a global config containing 'context-hook' and no global env flag,
    // the repo copy must stay silent.
    assert.equal((res.stdout || '').trim(), '');
    rmSync(fakeAppData, { recursive: true, force: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
