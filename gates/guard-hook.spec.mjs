// Tests for scripts/guard-hook.mjs - run with
// `node --test scripts/guard-hook.spec.mjs`. Each case pipes a PreToolUse
// payload on stdin and asserts on the decision JSON / silent allow.
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseHookStdout, runHookProcess } from './spec-helpers.mjs';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'guard-hook.mjs');

function runHook(payload) {
  return runHookProcess(SCRIPT, payload);
}

function decisionOf(result) {
  return parseHookStdout(result.stdout);
}

function expectBlock(result, pattern) {
  assert.equal(result.status, 0, result.stderr);
  const decision = decisionOf(result);
  assert.equal(decision?.decision, 'block');
  assert.match(decision.reason, pattern);
}

function expectAllow(result) {
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
}

const payload = (tool_name, tool_input) => ({
  hook_event_name: 'PreToolUse',
  tool_name,
  tool_input,
});

// --- file tools ---

test('blocks write to .env', () => {
  expectBlock(
    runHook(payload('write', { file_path: '/repo/.env' })),
    /secret env file/,
  );
});

test('blocks write to nested .env.local', () => {
  expectBlock(
    runHook(payload('edit', { file_path: 'apps/x/.env.local' })),
    /secret env file/,
  );
});

test('blocks apply_patch touching .env.production', () => {
  const patch =
    '*** Begin Patch\n*** Update File: config/.env.production\n@@\n-x\n+y\n*** End Patch';
  expectBlock(runHook(payload('apply_patch', { patch })), /secret env file/);
});

test('allows write to .env.example', () => {
  expectAllow(runHook(payload('write', { file_path: '.env.example' })));
});

test('allows write to normal source file', () => {
  expectAllow(runHook(payload('write', { file_path: 'src/app.ts' })));
});

// --- exec: env writes ---

test('blocks shell redirect into .env', () => {
  expectBlock(
    runHook(payload('exec', { command: 'echo KEY=1 > .env' })),
    /shell write to secret env file/,
  );
});

test('blocks tee into .env.local', () => {
  expectBlock(
    runHook(payload('exec', { command: 'cat x | tee .env.local' })),
    /shell write to secret env file/,
  );
});

test('allows reading .env.example', () => {
  expectAllow(runHook(payload('exec', { command: 'cat .env.example' })));
});

// --- exec: git ---

test('blocks force-push to main', () => {
  expectBlock(
    runHook(payload('exec', { command: 'git push --force origin main' })),
    /force-push to main\/master/,
  );
});

test('blocks force-with-lease to master', () => {
  expectBlock(
    runHook(
      payload('exec', {
        command: 'git push --force-with-lease origin master',
      }),
    ),
    /force-push/,
  );
});

test('allows force-push to feature branch', () => {
  expectAllow(
    runHook(
      payload('exec', {
        command: 'git push --force-with-lease origin feat/x',
      }),
    ),
  );
});

test('allows normal push to main', () => {
  expectAllow(runHook(payload('exec', { command: 'git push origin main' })));
});

test('blocks git reset --hard', () => {
  expectBlock(
    runHook(payload('exec', { command: 'git reset --hard HEAD~1' })),
    /reset --hard/,
  );
});

test('blocks git clean -fd', () => {
  expectBlock(
    runHook(payload('exec', { command: 'git clean -fd' })),
    /git clean/,
  );
});

test('blocks git checkout --', () => {
  expectBlock(
    runHook(payload('exec', { command: 'git checkout -- src/' })),
    /checkout/,
  );
});

test('blocks git restore without --staged', () => {
  expectBlock(
    runHook(payload('exec', { command: 'git restore src/app.ts' })),
    /git restore/,
  );
});

test('allows git restore --staged', () => {
  expectAllow(runHook(payload('exec', { command: 'git restore --staged .' })));
});

// --- robustness ---

test('malformed stdin exits 0 silently', () => {
  const result = runHook('not json');
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '');
});

test('unrelated tool names pass through', () => {
  expectAllow(runHook(payload('grep', { pattern: 'x' })));
});
