#!/usr/bin/env node
// guard-hook.mjs - PreToolUse policy hook (canonical dev-standards). Blocks tool calls that
// would write secret env files or run destructive/forbidden git operations.
// Wired in .devin/hooks.v1.json for write|edit|apply_patch|notebook_edit|exec.
//
// Contract: hooks must never break a session - any internal error exits 0.
// A block is signalled by printing {"decision":"block","reason":...} on
// stdout; allows print nothing.
//
// Rules:
//  1. File writes to `.env` / `.env.*` are blocked, EXCEPT `*.example`
//     templates (.env.example stays writable - agents legitimately update it).
//     Shell commands that redirect/copy into env paths are blocked likewise.
//  2. `git push` with a force flag targeting main/master is blocked
//     (instant-rejection rule); feature-branch force-push stays allowed.
//  3. Work-discarding git ops are blocked: `git reset --hard`,
//     `git clean -f*`, `git checkout --`, `git restore .|--worktree`.
import { readFileSync } from 'node:fs';
import { invokedAsScript } from './script-cli.mjs';

const FILE_TOOLS = new Set(['write', 'edit', 'apply_patch', 'notebook_edit']);
const ENV_PATH_RE = /(^|[/\\])\.env(\.[^/\\]*)?$/;
const ENV_EXAMPLE_RE = /\.example$/;
const PATCH_PATH_RE =
  /(?:\*\*\*\s+(?:Update|Add|Delete) File:\s*|diff --git\s+a\/\S+\s+b\/)([^\s*]+)/g;
const PATH_KEYS = ['file_path', 'notebook_path', 'path'];
const PATCH_TEXT_KEYS = ['patch', 'input', 'command'];

function isSecretEnvPath(pathStr) {
  const normalized = pathStr.replaceAll('\\', '/');
  return ENV_PATH_RE.test(normalized) && !ENV_EXAMPLE_RE.test(normalized);
}

function directToolPaths(toolInput) {
  const paths = [];
  for (const key of PATH_KEYS) {
    const value = toolInput?.[key];
    if (typeof value === 'string') paths.push(value);
  }
  return paths;
}

function patchTextPaths(toolInput) {
  const paths = [];
  for (const key of PATCH_TEXT_KEYS) {
    const value = toolInput?.[key];
    if (typeof value !== 'string') continue;
    for (const match of value.matchAll(PATCH_PATH_RE)) {
      if (match[1]) paths.push(match[1]);
    }
  }
  return paths;
}

function fileToolPaths(toolInput) {
  return [...directToolPaths(toolInput), ...patchTextPaths(toolInput)];
}

function checkFileTool(toolInput) {
  for (const p of fileToolPaths(toolInput)) {
    if (isSecretEnvPath(p)) {
      return `write to secret env file "${p}" is blocked (.env.example templates are allowed)`;
    }
  }
  return null;
}

const WRITE_OP_RE = />>?|\btee\b|\bcp\b|\bmv\b|\bsed\s+-i|\bdd\b/;
const ENV_TOKEN_RE = /[\w./~\\-]*\.env[\w.-]*/g;
const FORCE_FLAG_RES = [
  /-{1,2}force(?:-with-lease|-if-includes)?\b/,
  /(?:^|\s)-f(?:\s|$)/,
];
const MAIN_TARGET_RES = [
  /(?:^|\s)(?:main|master)(?:\s|$)/,
  /HEAD:(?:main|master)\b/,
];
const DISCARD_RULES = [
  {
    re: /\bgit\s+reset\s+--hard\b/,
    reason: 'git reset --hard discards uncommitted work - blocked',
  },
  {
    re: /\bgit\s+clean\b[^|;&]*-[a-zA-Z]*f/,
    reason: 'git clean -f deletes untracked files - blocked',
  },
  {
    re: /\bgit\s+checkout\s+(?:--|\.)/,
    reason: 'git checkout --/. discards uncommitted changes - blocked',
  },
];
const RESTORE_RE = /\bgit\s+restore\b/;
const STAGED_ONLY_RE = /--staged\b/;

function checkShellEnvWrite(command) {
  // Shell writes into secret env files (echo x > .env, tee .env.local, ...).
  if (!WRITE_OP_RE.test(command)) return null;
  for (const token of command.match(ENV_TOKEN_RE) ?? []) {
    if (isSecretEnvPath(token)) {
      return `shell write to secret env file "${token}" is blocked`;
    }
  }
  return null;
}

function isForcePushToMain(command) {
  const isPush = /\bgit\b/.test(command) && /\bpush\b/.test(command);
  const forced = FORCE_FLAG_RES.some((re) => re.test(command));
  const onMain = MAIN_TARGET_RES.some((re) => re.test(command));
  return isPush && forced && onMain;
}

function checkGitForcePush(command) {
  if (!isForcePushToMain(command)) return null;
  return 'git force-push to main/master is blocked (main only advances via merged PRs)';
}

function checkGitWorkDiscard(command) {
  for (const rule of DISCARD_RULES) {
    if (rule.re.test(command)) return rule.reason;
  }
  // `git restore` without --staged discards worktree changes; --staged only
  // unstages and is safe.
  if (RESTORE_RE.test(command) && !STAGED_ONLY_RE.test(command)) {
    return 'git restore discards uncommitted changes - blocked (use --staged to unstage only)';
  }
  return null;
}

function checkExecCommand(command) {
  return (
    checkShellEnvWrite(command) ??
    checkGitForcePush(command) ??
    checkGitWorkDiscard(command)
  );
}

function checkExecTool(toolInput) {
  return typeof toolInput.command === 'string'
    ? checkExecCommand(toolInput.command)
    : null;
}

function usableInput(payload) {
  const toolName = payload?.tool_name;
  const toolInput = payload?.tool_input;
  return (
    typeof toolName === 'string' && !!toolInput && typeof toolInput === 'object'
  );
}

// Pure decision function - returns a block reason or null.
export function decide(payload) {
  if (!usableInput(payload)) return null;
  const { tool_name: toolName, tool_input: toolInput } = payload;
  if (FILE_TOOLS.has(toolName)) return checkFileTool(toolInput);
  if (toolName === 'exec') return checkExecTool(toolInput);
  return null;
}

function block(reason) {
  process.stdout.write(`${JSON.stringify({ decision: 'block', reason })}\n`);
}

function main() {
  let raw = '';
  try {
    raw = readFileSync(0, 'utf8');
  } catch {
    return;
  }
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return;
  }
  const reason = decide(payload);
  if (reason) block(reason);
}

if (invokedAsScript(new URL(import.meta.url).href)) {
  try {
    main();
  } catch (error) {
    // hooks must never break a session, but the failure stays observable
    process.stderr.write(`guard-hook: handler failed: ${error}\n`);
  }
}
