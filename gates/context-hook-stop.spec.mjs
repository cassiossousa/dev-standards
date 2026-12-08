// Stop-hook cases for scripts/context-hook.mjs - require a real git repo
// with a pushed origin, so they live apart from the plain-project specs.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import {
  cleanupGitProject,
  editSourceFile,
  gitCmd,
  makeGitProject,
  parseStdout,
  runHook,
} from './context-hook-fixture.mjs';

test('Stop blocks once per prompt when flag is set and work is pushed', () => {
  const { dir, originParent } = makeGitProject();
  try {
    editSourceFile(dir);
    const first = runHook(dir, {
      hook_event_name: 'Stop',
      session_id: 's1',
      prompt_id: 'p1',
      stop_hook_active: false,
    });
    const out = parseStdout(first.stdout);
    assert.equal(out.decision, 'block');
    assert.match(out.reason, /context-scout skill/);

    // second stop attempt for the same prompt is allowed through
    const second = runHook(dir, {
      hook_event_name: 'Stop',
      session_id: 's1',
      prompt_id: 'p1',
      stop_hook_active: false,
    });
    assert.equal(second.stdout, '');

    // a new prompt gets nudged again while the flag persists
    const third = runHook(dir, {
      hook_event_name: 'Stop',
      session_id: 's1',
      prompt_id: 'p2',
      stop_hook_active: false,
    });
    assert.equal(parseStdout(third.stdout).decision, 'block');

    // stop_hook_active always allows
    const active = runHook(dir, {
      hook_event_name: 'Stop',
      session_id: 's1',
      prompt_id: 'p3',
      stop_hook_active: true,
    });
    assert.equal(active.stdout, '');
  } finally {
    cleanupGitProject(dir, originParent);
  }
});

test('Stop stays silent until changes are committed and pushed', () => {
  const { dir, originParent } = makeGitProject();
  const stop = (promptId) =>
    runHook(dir, {
      hook_event_name: 'Stop',
      session_id: 's1',
      prompt_id: promptId,
      stop_hook_active: false,
    }).stdout;
  try {
    editSourceFile(dir);
    // uncommitted change -> silent, and the once-per-prompt marker stays free
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'src', 'foo.ts'), 'export const x = 1;\n');
    assert.equal(stop('p1'), '');

    // committed but unpushed -> still silent
    gitCmd(dir, ['add', '-A']);
    gitCmd(dir, ['commit', '-m', 'work']);
    assert.equal(stop('p2'), '');

    // pushed -> the very end: nudge fires. p1 was attempted while dirty, so
    // its once-per-prompt marker was never consumed and it blocks now.
    gitCmd(dir, ['push']);
    const out = parseStdout(stop('p1'));
    assert.equal(out.decision, 'block');
    assert.match(out.reason, /context-scout skill/);
  } finally {
    cleanupGitProject(dir, originParent);
  }
});

test('Stop is silent without the unsurveyed-edits flag', () => {
  const { dir, originParent } = makeGitProject();
  try {
    const r = runHook(dir, {
      hook_event_name: 'Stop',
      session_id: 's1',
      prompt_id: 'p1',
      stop_hook_active: false,
    });
    assert.equal(r.stdout, '');
  } finally {
    cleanupGitProject(dir, originParent);
  }
});
