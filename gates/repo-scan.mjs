// Shared filesystem/config helpers for the repo-level exemption proof
// gate confirm-allowlist (gateConfig proofs). Kept in one module so the
// proofs cannot drift into clones of each other.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { packageManifestPaths } from './package-manifest-paths.mjs';

export function normalizeRelPath(p) {
  return p.replace(/\\/g, '/').replace(/^\.\//, '');
}

export function readJsonSafe(root, rel) {
  try {
    return JSON.parse(readFileSync(path.join(root, rel), 'utf8'));
  } catch {
    return null;
  }
}

// Every `npm run`-able command string declared in workspace package.json
// scripts, root manifest first.
export function packageScriptCommands(root) {
  const commands = [];
  for (const manifest of packageManifestPaths(root)) {
    if (!existsSync(manifest)) continue;
    const pkg = readJsonSafe(
      root,
      normalizeRelPath(path.relative(root, manifest)),
    );
    for (const cmd of Object.values(pkg?.scripts ?? {})) {
      if (typeof cmd === 'string') commands.push(cmd);
    }
  }
  return commands;
}

// Every command string declared in standards.config.json verify.suites
// (string entries and {name|args} objects both reduce to runnable text).
export function verifySuiteCommands(root) {
  const cfg = readJsonSafe(root, 'standards.config.json');
  const suites = cfg?.gateConfig?.verify?.suites ?? cfg?.verify?.suites;
  const out = [];
  const collect = (node) => {
    if (typeof node === 'string') out.push(node);
    else if (Array.isArray(node)) node.forEach(collect);
    else if (node && typeof node === 'object') {
      for (const v of Object.values(node)) collect(v);
    }
  };
  collect(suites);
  return out;
}

// Commands that own a gate surface: package scripts + verify suite steps.
export function owningCommands(root) {
  return [...packageScriptCommands(root), ...verifySuiteCommands(root)];
}
