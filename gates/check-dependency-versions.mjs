import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { gateConfig } from './gate-config.mjs';
import { createLogger } from './logger.mjs';
import { resolveRootArg, workspaceDirs } from './repo-root.mjs';
import {
  hasUnsatisfiableResolvedVersion,
  rangesAreMutuallyExclusive,
} from './semver-lite.mjs';

// Gate: a dependency declared by two or more workspaces ("shared") must
// resolve to exactly one version in package-lock.json. A second resolved
// copy means version drift across manifests or a nested install that range
// alignment / `npm dedupe` should remove. Transitive-only duplicates
// (declared by a single workspace) are npm's normal nesting and are not
// checked. Sanctioned exceptions live in standards.config.json ->
// gateConfig.dependencyVersions.allowlist ({ "name": "reason" }) - delete
// the entry when the exception goes away. Single-package repos (no
// workspaces) pass trivially.
//
// This gate is also the deterministic proof for its allowlist category:
// an allowlisted dep is exempt ONLY while the duplication is provably
// forced - either the declared ranges are mutually exclusive across
// workspaces, or a resolved version satisfies no declared range (a
// transitive/nested copy). An allowlist entry that cannot prove necessity
// fails the gate.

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

// dep name -> Map(version range -> Set of workspace dirs declaring it)
function declaredRanges(root) {
  const declared = new Map();
  for (const manifest of workspacePackageJsons(root)) {
    const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
    const ws = path.relative(root, path.dirname(manifest)) || '.';
    for (const section of DEP_SECTIONS) {
      for (const [name, range] of Object.entries(pkg[section] ?? {})) {
        if (typeof range !== 'string') continue;
        if (!declared.has(name)) declared.set(name, new Map());
        const byRange = declared.get(name);
        if (!byRange.has(range)) byRange.set(range, new Set());
        byRange.get(range).add(ws);
      }
    }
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

const declared = declaredRanges(ROOT);
const shared = new Set(
  [...declared.entries()]
    .filter(([, byRange]) => {
      const workspaces = new Set();
      for (const ws of byRange.values()) for (const w of ws) workspaces.add(w);
      return workspaces.size >= 2;
    })
    .map(([name]) => name),
);
const resolved = resolvedVersions(ROOT, shared);

// All declared range strings for a dep across every workspace/section.
function declaredRangeList(name) {
  const byRange = declared.get(name);
  return byRange ? [...byRange.keys()] : [];
}

// The allowlist proof: duplication must be forced by the manifests, not
// merely tolerated. Two deterministic proofs suffice:
//   1. rangesAreMutuallyExclusive - no single version satisfies every
//      workspace's declared range (e.g. react 18 pin vs ^19).
//   2. hasUnsatisfiableResolvedVersion - a locked version satisfies no
//      declared range, so it is a nested/transitive copy (e.g. vite 6
//      under a vite-8 workspace set, zod 3 under chromium-bidi).
function allowlistProven(name) {
  const ranges = declaredRangeList(name);
  const versions = [...(resolved.get(name)?.keys() ?? [])];
  if (versions.length <= 1) return false;
  return (
    rangesAreMutuallyExclusive(ranges, versions) ||
    hasUnsatisfiableResolvedVersion(ranges, versions)
  );
}

const violations = [];
const unprovenAllowlist = [];
const staleAllowlist = new Set(ALLOWLIST.keys());
for (const name of [...shared].toSorted()) {
  const byVersion = resolved.get(name);
  if (!byVersion || byVersion.size <= 1) continue;
  staleAllowlist.delete(name);
  if (!ALLOWLIST.has(name)) {
    const detail = [...byVersion.entries()]
      .map(
        ([version, paths]) =>
          `${version} (${paths.length}x, e.g. ${paths[0]})`,
      )
      .join('; ');
    violations.push(
      `${name}: declared in multiple workspaces but resolves to ${byVersion.size} versions - ${detail}`,
    );
    continue;
  }
  if (!allowlistProven(name)) {
    unprovenAllowlist.push(name);
  }
}
// Every allowlist entry must correspond to a currently-duplicated shared
// dep - anything else is dead config and fails as stale.
const unused = [...staleAllowlist];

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
if (unprovenAllowlist.length > 0) {
  log.error(
    'ALLOWLIST entries whose duplication is not provably forced ' +
      '(mutually exclusive ranges or an unsatisfiable resolved version) - ' +
      'dedupe or drop the entry:',
  );
  for (const name of unprovenAllowlist) log.error(`  ${name}`);
}
if (unused.length > 0) {
  log.error(
    `Stale ALLOWLIST entries (no longer duplicated - remove them): ${unused.join(', ')}`,
  );
}
if (violations.length > 0 || unprovenAllowlist.length > 0 || unused.length > 0) {
  process.exit(1);
}
log.info(
  `check-dependency-versions: clean (${shared.size} shared deps checked)`,
);
