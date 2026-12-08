#!/usr/bin/env node
// .agents/context lifecycle hook - canonical dev-standards implementation.
// Wired for SessionStart, PostCompaction, PostToolUse, Stop, SessionEnd.
// Always exits 0; any internal failure is silent so hooks never break a session.
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { isAbsolute, join } from 'node:path';

const WRITE_TOOLS = new Set(['write', 'edit', 'apply_patch', 'notebook_edit']);

const projectDir = process.env.DEVIN_PROJECT_DIR || process.cwd();
const contextDir = join(projectDir, '.agents', 'context');
const runtimeDir = join(contextDir, '.runtime');
const indexFile = join(contextDir, 'index.md');
const flagFile = join(runtimeDir, 'unsurveyed-edits');

function emit(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function bail() {
  process.exit(0);
}

function git(args) {
  try {
    return execFileSync('git', args, {
      cwd: projectDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    }).trim();
  } catch {
    return null;
  }
}

// When the global dispatcher already routes to this script, the per-repo
// .devin/hooks.v1.json copy must stay silent or context injects twice.
// Candidates: %APPDATA%/devin (Windows) and ~/.config/devin (POSIX).
function configCandidates() {
  const bases = [process.env.APPDATA, process.env.USERPROFILE, process.env.HOME]
    .filter(Boolean)
    .map((v) => (v === process.env.APPDATA ? v : join(v, '.config')));
  return bases.map((b) => join(b, 'devin', 'config.json'));
}

function configMentionsHook(file) {
  try {
    const text = readFileSync(file, 'utf8');
    return text.includes('context-hook') || text.includes('context_hook');
  } catch {
    // missing/unreadable config - keep checking
    return false;
  }
}

function deferToGlobal() {
  if (process.env.DEVIN_CONTEXT_HOOK === 'global') return false;
  return configCandidates().some(configMentionsHook);
}

// The scout skill name differs per repo (hub-context-scout, api-context-scout,
// ...); consumers declare it in standards.config.json -> contextHook.scoutSkill.
function scoutSkill() {
  try {
    const config = JSON.parse(
      readFileSync(join(projectDir, 'standards.config.json'), 'utf8'),
    );
    const name = config?.contextHook?.scoutSkill;
    return typeof name === 'string' && name !== '' ? name : 'context-scout';
  } catch {
    return 'context-scout';
  }
}

function areaFiles() {
  try {
    return readdirSync(contextDir).filter(
      (f) => f.endsWith('.md') && f !== 'index.md',
    );
  } catch {
    return [];
  }
}

function lastReviewedSha(file) {
  try {
    const head = readFileSync(join(contextDir, file), 'utf8').slice(0, 4000);
    const m = head.match(/^last-reviewed:\s*([0-9a-f]{7,40})\s*$/im);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

function commitsBehind(sha) {
  const out = git(['rev-list', '--count', `${sha}..HEAD`]);
  if (out === null) return null;
  const n = Number.parseInt(out, 10);
  return Number.isNaN(n) ? null : n;
}

function staleness() {
  const head = git(['rev-parse', 'HEAD']);
  const rows = [];
  let maxBehind = 0;
  for (const f of areaFiles()) {
    const sha = lastReviewedSha(f);
    if (!sha) {
      rows.push(`- \`${f}\` - no last-reviewed marker`);
      continue;
    }
    const behind = commitsBehind(sha);
    if (behind !== null) maxBehind = Math.max(maxBehind, behind);
    const suffix = behind === null ? '' : `, ${behind} commit(s) behind HEAD`;
    rows.push(`- \`${f}\` - reviewed at \`${sha.slice(0, 8)}\`${suffix}`);
  }
  return { head, maxBehind, rows };
}

function handleInject(event) {
  let index;
  try {
    index = readFileSync(indexFile, 'utf8').trim();
  } catch {
    return;
  }
  const { maxBehind, rows } = staleness();
  const context = [
    '## Agent context (auto-injected from .agents/context/)',
    '',
    index,
    '',
    `Freshness (HEAD vs last scout review${maxBehind > 0 ? ` - ${maxBehind} commit(s) behind` : ''}):`,
    ...rows,
    '',
    `Protocol: read the relevant area file under .agents/context/ before editing that area. The scout refreshes these files - run /${scoutSkill()} after meaningful changes.`,
  ].join('\n');
  emit({
    hookSpecificOutput: { hookEventName: event, additionalContext: context },
  });
}

function editedFilePath(payload) {
  const input = payload.tool_input ?? {};
  return String(input.file_path ?? input.path ?? '').replace(/\\/g, '/');
}

function normalizePath(p) {
  return p.replace(/\\/g, '/').replace(/\/+$/, '');
}

// Only edits inside THIS project arm its scout flag - sibling-repo work
// must not nudge a scout that has nothing to review.
function insideProject(filePath) {
  if (!filePath) return true; // unknown path - assume local, flag anyway
  const file = normalizePath(filePath);
  if (!isAbsolute(file)) return true; // relative path - assume local
  const root = normalizePath(projectDir);
  if (process.platform === 'win32') {
    return file.toLowerCase().startsWith(`${root.toLowerCase()}/`);
  }
  return file.startsWith(`${root}/`);
}

function handlePostToolUse(payload) {
  if (!WRITE_TOOLS.has(payload.tool_name || '')) return;
  const filePath = editedFilePath(payload);
  if (filePath.includes('/.agents/context/')) return;
  if (!insideProject(filePath)) return;
  try {
    mkdirSync(runtimeDir, { recursive: true });
    writeFileSync(flagFile, '1\n');
  } catch {
    // runtime state is best-effort
  }
}

// The Stop nudge fires only once work is finished: clean tree AND no
// unpushed commits (@{u}..HEAD == 0); mid-task stops stay silent.
function cleanAndPushed() {
  const status = git(['status', '--porcelain']);
  if (status === null || status !== '') return false;
  return git(['rev-list', '--count', '@{u}..HEAD']) === '0';
}

function handleStop(payload) {
  if (payload.stop_hook_active) return;
  if (!existsSync(flagFile)) return;
  if (!cleanAndPushed()) return;
  const promptId = String(payload.prompt_id || 'unknown').replace(
    /[^a-zA-Z0-9_-]/g,
    '_',
  );
  const blockedFile = join(runtimeDir, `blocked-${promptId}`);
  try {
    mkdirSync(runtimeDir, { recursive: true });
    writeFileSync(blockedFile, '1\n', { flag: 'wx' });
  } catch {
    return; // already nudged for this prompt
  }
  emit({
    decision: 'block',
    reason:
      `Code changed this session but .agents/context/ has not been scouted. Invoke the /${scoutSkill()} skill (runs the scout subagent) to refresh project context before stopping. If the changes are trivial, the scout may clear the flag without content edits.`,
  });
}

function handleSessionEnd() {
  try {
    rmSync(runtimeDir, { recursive: true, force: true });
  } catch {
    // best-effort cleanup
  }
}

function readPayload() {
  try {
    return JSON.parse(readFileSync(0, 'utf8'));
  } catch {
    return null;
  }
}

const HANDLERS = {
  SessionStart: (payload) => handleInject(payload.hook_event_name),
  PostCompaction: (payload) => handleInject(payload.hook_event_name),
  PostToolUse: handlePostToolUse,
  Stop: handleStop,
  SessionEnd: handleSessionEnd,
};

function main() {
  const payload = readPayload();
  if (!payload || !existsSync(contextDir) || deferToGlobal()) bail();
  const handler = HANDLERS[payload.hook_event_name];
  if (handler) handler(payload);
  bail();
}

try {
  main();
} catch {
  bail();
}
