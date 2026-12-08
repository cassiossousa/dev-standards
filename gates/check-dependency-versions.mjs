import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { gateConfig } from './gate-config.mjs';
import { createLogger } from './logger.mjs';
import { resolveRootArg, workspaceDirs } from './repo-root.mjs';

// Gate: a dependency declared by two or more workspaces ("shared") must
// resolve to exactly one version in package-lock.json. A second resolved
// copy means version drift across manifests or a nested install that range
// alignment / `npm dedupe` should remove. Transitive-only duplicates
// (declared by a single workspace) are npm's normal nesting and are not
// checked. Sanctioned exceptions live in standards.config.json ->
// gateConfig.dependencyVersions.allowlist ({ "name": "reason" }) - delete
// the entry when the exception goes away. Single-package repos (no
// workspaces) pass trivially.

const log = createLogger('check-dependency-versions');
const ROOT = resolveRootArg();
const DEP_SECTIONS = ['dependencies', 'devDependencies', 'peerDependencies'];

const configured = gateConfig().dependencyVersions?.allowlist;
const ALLOWLIST = new Map(
  configured && typeof configured === 'object'
    ? Object.entries(configured)
    : [],
);

function workspacePackageJsons(root) {
  return ['', ...workspaceDirs(root)]
    .map((dir) => path.join(root, dir, 'package.json'))
    .filter((manifest) => existsSync(manifest));
}

function declaredSections(pkg) {
  return DEP_SECTIONS.flatMap((section) => Object.keys(pkg[section] ?? {}));
}

// dep name -> set of workspace dirs declaring it (any dep section)
function declaredWorkspaces(root) {
  const declared = new Map();
  const add = (name, ws) => {
    if (!declared.has(name)) declared.set(name, new Set());
    declared.get(name).add(ws);
  };
  for (const manifest of workspacePackageJsons(root)) {
    const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
    const ws = path.relative(root, path.dirname(manifest)) || '.';
    for (const name of declaredSections(pkg)) add(name, ws);
  }
  return declared;
}

function packageName(key) {
  const idx = key.lastIndexOf('node_modules/');
  return idx === -1 ? '' : key.slice(idx + 'node_modules/'.length);
}

function addResolved(resolved, name, version, key) {
  if (!resolved.has(name)) resolved.set(name, new Map());
  const byVersion = resolved.get(name);
  if (!byVersion.has(version)) byVersion.set(version, []);
  byVersion.get(version).push(key);
}

function lockPackages(root) {
  const lock = JSON.parse(
    readFileSync(path.join(root, 'package-lock.json'), 'utf8'),
  );
  return Object.entries(lock.packages ?? {}).filter(
    ([key, info]) =>
      info.link !== true &&
      typeof info.version === 'string' &&
      packageName(key) !== '',
  );
}

// dep name -> Map(version -> lockfile paths) across every node_modules entry
function resolvedVersions(root, names) {
  const resolved = new Map();
  for (const [key, info] of lockPackages(root)) {
    const name = packageName(key);
    if (names.has(name)) addResolved(resolved, name, info.version, key);
  }
  return resolved;
}

const declared = declaredWorkspaces(ROOT);
const shared = new Set(
  [...declared.entries()]
    .filter(([, workspaces]) => workspaces.size >= 2)
    .map(([name]) => name),
);
const resolved = resolvedVersions(ROOT, shared);

const violations = [];
const staleAllowlist = new Set(ALLOWLIST.keys());
for (const name of [...shared].toSorted()) {
  const byVersion = resolved.get(name);
  if (!byVersion || byVersion.size <= 1) continue;
  staleAllowlist.delete(name);
  if (ALLOWLIST.has(name)) continue;
  const detail = [...byVersion.entries()]
    .map(
      ([version, paths]) => `${version} (${paths.length}x, e.g. ${paths[0]})`,
    )
    .join('; ');
  violations.push(
    `${name}: declared in ${declared.get(name).size} workspaces but resolves to ${byVersion.size} versions - ${detail}`,
  );
}
// Allowlist entries for deps that are shared here but no longer duplicated
// are stale. Entries for deps absent from this tree can't be assessed.
const unused = [...staleAllowlist].filter(
  (name) =>
    shared.has(name) && (!resolved.get(name) || resolved.get(name).size <= 1),
);

if (violations.length > 0) {
  log.error(
    'Shared dependencies resolve to multiple versions in package-lock.json:',
  );
  for (const violation of violations) log.error(`  ${violation}`);
  log.error(
    'Align the declared ranges or remove the nested copy (npm dedupe), ' +
      'or document the exception in standards.config.json gateConfig.dependencyVersions.allowlist.',
  );
}
if (unused.length > 0) {
  log.error(
    `Stale ALLOWLIST entries (no longer duplicated - remove them): ${unused.join(', ')}`,
  );
}
if (violations.length > 0 || unused.length > 0) process.exit(1);
log.info(
  `check-dependency-versions: clean (${shared.size} shared deps checked)`,
);
