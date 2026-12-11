#!/usr/bin/env node
// check-diff-size.mjs - blast-radius gate: counts files changed between the
// merge-base of HEAD and a base ref (default origin/main) and the committed
// HEAD tree. Working-tree and staged-but-uncommitted files are NOT counted -
// same contract as the other verify gates (lint-staged owns the working tree).
//
// Exit 1 only when the count exceeds --fail AND no commit in the range carries
// the escape marker (default `large-change`, matching the `no-visual-change`
// commit-marker precedent). Counts above --fail with the marker, or above
// --warn without it, warn but pass. A missing base ref or merge-base prints a
// skip notice and exits 0 - fresh clones without origin/main are needs-env,
// never a fake failure.
//
// Use `node scripts/check-diff-size.mjs --base <ref> --warn <n> --fail <n>
// --marker <string>`; `--root <dir>` points the gate at a fixture tree in specs.
import { execFileSync } from 'node:child_process';
import { gateConfig } from './gate-config.mjs';
import { gitEnv } from './git-env.mjs';
import { createLogger } from './logger.mjs';
import { resolveRootArg } from './repo-root.mjs';
import { invokedAsScript } from './script-cli.mjs';

const log = createLogger('check-diff-size');

// Consumers tune thresholds via standards.config.json -> gateConfig.diffSize
// ({ base, warn, fail, marker }); CLI flags still win over both.
const configured = gateConfig().diffSize ?? {};
export const DEFAULTS = {
  base: configured.base ?? 'origin/main',
  warn: configured.warn ?? 40,
  fail: configured.fail ?? 120,
  marker: configured.marker ?? 'large-change',
};

export function parseArgs(argv = process.argv) {
  const read = (flag, fallback) => {
    const index = argv.indexOf(flag);
    return index === -1 ? fallback : argv[index + 1];
  };
  const num = (flag, fallback) => {
    const raw = read(flag, null);
    if (raw === null) return fallback;
    const value = Number.parseInt(raw, 10);
    return Number.isFinite(value) && value > 0 ? value : fallback;
  };
  return {
    base: read('--base', DEFAULTS.base),
    warn: num('--warn', DEFAULTS.warn),
    fail: num('--fail', DEFAULTS.fail),
    marker: read('--marker', DEFAULTS.marker),
  };
}

function git(root, args) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: gitEnv(),
  }).trim();
}

// Null when the base ref is missing or shares no history with HEAD.
export function mergeBase(root, base) {
  try {
    return git(root, ['merge-base', base, 'HEAD']) || null;
  } catch {
    return null;
  }
}

export function changedFiles(root, baseSha) {
  return git(root, ['diff', '--name-only', baseSha, 'HEAD'])
    .split('\n')
    .map((f) => f.trim())
    .filter(Boolean);
}

export function rangeHasMarker(root, baseSha, marker) {
  const messages = git(root, ['log', '--format=%B', `${baseSha}..HEAD`]);
  return messages.includes(marker);
}

export function evaluate({ count, warn, fail, markerPresent }) {
  if (count > fail && !markerPresent) return 'fail';
  if (count > warn) return 'warn';
  return 'ok';
}

async function main() {
  const root = resolveRootArg();
  const { base, warn, fail, marker } = parseArgs();

  const baseSha = mergeBase(root, base);
  if (baseSha === null) {
    log.info(`Diff-size check skipped: no merge-base vs ${base}.`);
    return;
  }

  const files = changedFiles(root, baseSha);
  const count = files.length;
  const markerPresent = count > fail && rangeHasMarker(root, baseSha, marker);
  const verdict = evaluate({ count, warn, fail, markerPresent });

  log.info(
    `Diff size: ${count} file(s) changed vs ${base} (${baseSha.slice(0, 8)}).`,
  );

  if (verdict === 'fail') {
    log.error(
      `${count} files changed exceeds the ${fail}-file blast-radius budget. ` +
        'Decompose the change into independently verifiable chunks ' +
        '(.agents/skills/epic-chunk) or get explicit approval and mark a ' +
        `commit message with "${marker}".`,
    );
    process.exit(1);
  }
  if (verdict === 'warn') {
    log.warn(
      `${count} files changed is above the ${warn}-file advisory budget - ` +
        'consider chunking before this grows further.',
    );
    return;
  }
  log.info('Diff-size check OK.');
}

const SCRIPT_URL = new URL(import.meta.url).href;
if (invokedAsScript(SCRIPT_URL)) await main();
