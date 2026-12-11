import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { gateConfig } from './gate-config.mjs';
import { createLogger } from './logger.mjs';
import { resolveRootArg } from './repo-root.mjs';
import { invokedAsScript } from './script-cli.mjs';
import { walk } from './walk.mjs';

const log = createLogger('check-gate-profiles');

// Gate: every gates/**/*.mjs must be covered by sync/profiles.json - an
// exact {"from": "gates/x.mjs"} mapping or a directory prefix
// ({"from": "gates/sub/"}). Unmapped files never reach consumers, so a gate
// or shared helper importing them breaks every vendored copy downstream
// (this is how gates/git-env.mjs shipped broken in dev-standards#25).
//
// Dev-standards only: consumers vendor scripts/, not gates/, and resolve
// their file set through .standards-sync.json instead. Exemptions live in
// standards.config.json gateConfig.gateProfiles.exempt for intentionally
// dev-only files. Coverage is checked against the UNION of all profiles -
// per-profile import closure is a finer check this gate does not attempt.

function resolveMappings(profiles, name, seen = new Set()) {
  if (seen.has(name)) return [];
  seen.add(name);
  const def = profiles[name];
  if (Array.isArray(def)) return def;
  if (def && typeof def === 'object') {
    const inherited =
      typeof def.extends === 'string'
        ? resolveMappings(profiles, def.extends, seen)
        : [];
    return [...inherited, ...(Array.isArray(def.files) ? def.files : [])];
  }
  return [];
}

function profileFroms(root) {
  const file = path.join(root, 'sync', 'profiles.json');
  if (!existsSync(file)) return null;
  const { profiles } = JSON.parse(readFileSync(file, 'utf8'));
  return Object.keys(profiles).flatMap((name) =>
    resolveMappings(profiles, name).map((m) => m.from),
  );
}

function isCovered(rel, froms) {
  return froms.some(
    (from) => from === rel || (from.endsWith('/') && rel.startsWith(from)),
  );
}

export function unmappedGateFiles(root) {
  // Missing profiles.json fails closed: without the mapping source no
  // gates file can prove coverage.
  const froms = profileFroms(root) ?? [];
  const exempt = new Set(
    (gateConfig(root).gateProfiles?.exempt ?? []).map((p) =>
      p.replaceAll('\\', '/'),
    ),
  );
  const gatesDir = path.join(root, 'gates');
  if (!existsSync(gatesDir)) return [];
  const missing = [];
  for (const file of walk(gatesDir, (p) => p.endsWith('.mjs'))) {
    const rel = path.relative(root, file).replaceAll('\\', '/');
    if (!isCovered(rel, froms) && !exempt.has(rel)) missing.push(rel);
  }
  return missing.toSorted();
}

async function main() {
  const root = resolveRootArg();
  const missing = unmappedGateFiles(root);
  if (missing.length === 0) {
    log.info('check-gate-profiles: all gates files covered by profiles');
    return;
  }
  for (const file of missing) {
    log.error(`${file} is not mapped in sync/profiles.json`);
  }
  log.error(
    `${missing.length} gates file(s) missing from profiles - add a mapping ` +
      `or list them in gateConfig.gateProfiles.exempt.`,
  );
  process.exit(1);
}

const SCRIPT_URL = new URL(import.meta.url).href;
if (invokedAsScript(SCRIPT_URL)) await main();
