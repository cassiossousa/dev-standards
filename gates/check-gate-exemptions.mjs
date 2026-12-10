// The single deterministic gate for the standards.config.json
// `gateConfig` exemption category. Every exemption-bearing key gets one
// mechanical proof - no free-text reasons, no trust-me entries:
//
//   newCodeTests.exemptSegments        - segment occurs in real paths and
//     hides no file that isTargetFile would require a test for.
//   newCodeTests.infrastructureScripts - basename resolves to script files
//     that a package.json script or verify.suites step owns.
//   scriptOrchestration.singleProcessGates - path exists under
//     scripts//orchestrators/, is referenced by a package script or verify
//     step, and does not orchestrate other gates.
//   dependencyVersions.allowlist       - shape only; semantic necessity is
//     proven by check-dependency-versions.mjs (the owning gate for that
//     category).
//   duplicateCode.ignore               - glob matches >=1 real file and
//     never matches the entire scan surface.
//   lintStaged.ignore                  - substring matches >=1 real file and
//     every match is a non-hand-source surface (generated/config/data).
//   dataLiterals.exemptFragments       - fragment occurs in >=1 real path.
//
// Stale exemptions (matching nothing on disk) fail - delete them.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { gateConfig } from './gate-config.mjs';
import { createLogger } from './logger.mjs';
import { packageManifestPaths } from './package-manifest-paths.mjs';
import { resolveRootArg } from './repo-root.mjs';
import { isExemptPath, isTargetFileCore } from './new-code/targets.mjs';

const log = createLogger('check-gate-exemptions');
const ROOT = resolveRootArg();

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'coverage',
  '.output',
  '.vercel',
  '.stryker-tmp',
  '.next',
  '.turbo',
]);
const WALK_TOPS = [
  'apps',
  'packages',
  'src',
  'scripts',
  'orchestrators',
  'e2e',
  'tools',
];
const LINTABLE_EXT = /\.(?:[cm]?[jt]sx?|css)$/;
const SCRIPT_SURFACE = /^(?:scripts|orchestrators)\//;

// ---------------------------------------------------------------- files

function walkFiles() {
  const out = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSafe(dir);
    } catch {
      return;
    }
    for (const ent of entries) {
      const abs = path.join(dir, ent.name);
      const rel = normalize(path.relative(ROOT, abs));
      if (ent.isDirectory()) {
        // Only hard skip-dirs are pruned - consumer-declared exemptSegments
        // must NOT hide files from this walk, or the gate could not see the
        // very paths an exemption claims.
        if (!SKIP_DIRS.has(ent.name)) walk(abs);
      } else {
        out.push(rel);
      }
    }
  };
  for (const top of WALK_TOPS) {
    const abs = path.join(ROOT, top);
    if (existsSync(abs)) walk(abs);
  }
  // Root-level files (configs consumers exempt wholesale).
  try {
    for (const ent of readdirSafe(ROOT)) {
      if (ent.isFile()) out.push(normalize(ent.name));
    }
  } catch {
    // root unreadable - tops already covered
  }
  return out;
}

function readdirSafe(dir) {
  return readdirSync(dir, { withFileTypes: true });
}

function normalize(p) {
  return p.replace(/\\/g, '/');
}

function readJsonSafe(rel) {
  try {
    return JSON.parse(readFileSync(path.join(ROOT, rel), 'utf8'));
  } catch {
    return null;
  }
}

// ------------------------------------------------------- shared lookups

let FILES = null;
function allFiles() {
  if (FILES === null) FILES = walkFiles().toSorted();
  return FILES;
}

function packageScriptCommands() {
  const commands = [];
  for (const manifestPath of packageManifestPaths(ROOT)) {
    const manifest = readJsonSafe(
      normalize(path.relative(ROOT, manifestPath)),
    );
    for (const cmd of Object.values(manifest?.scripts ?? {})) {
      if (typeof cmd === 'string') commands.push(cmd);
    }
  }
  return commands;
}

function verifySuiteCommands() {
  const cfg = readJsonSafe('standards.config.json');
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

function owningCommands() {
  return [...packageScriptCommands(), ...verifySuiteCommands()];
}

function hasGeneratedMarker(rel) {
  const abs = path.join(ROOT, rel);
  try {
    return /GENERATED|AUTO-GENERATED|DO NOT EDIT/i.test(
      readFileSync(abs, 'utf8').slice(0, 2048),
    );
  } catch {
    return false;
  }
}

// ------------------------------------------------------------- proofs

const violations = [];

function checkArray(key, value, itemProof) {
  if (value === undefined) return;
  if (!Array.isArray(value)) {
    violations.push(`gateConfig.${key}: must be an array`);
    return;
  }
  value.forEach((item, i) => {
    if (typeof item !== 'string' || item.trim() === '') {
      violations.push(`gateConfig.${key}[${i}]: must be a non-empty string`);
      return;
    }
    const fail = itemProof(item.trim(), i);
    if (fail !== null) violations.push(`gateConfig.${key}[${i}] "${item}": ${fail}`);
  });
}

function proofExemptSegments(segment) {
  if (segment === '' || segment.includes('/') || segment.includes('\\')) {
    return 'must be a single path segment, not a path';
  }
  const matches = allFiles().filter((rel) =>
    rel.split('/').includes(segment),
  );
  if (matches.length === 0) return 'matches no path in the repo (stale)';
  // Core check: would any matched file need a test if the consumer
  // exemptions did not exist? If yes, the segment is hiding real targets.
  const hiding = matches.filter((rel) => isTargetFileCore(rel, ROOT));
  if (hiding.length > 0) {
    return `hides ${hiding.length} target file(s) that require tests, e.g. ${hiding[0]}`;
  }
  return null;
}

function proofInfrastructureScript(basename) {
  const files = allFiles().filter(
    (rel) =>
      SCRIPT_SURFACE.test(rel) &&
      path.posix.basename(rel) === basename,
  );
  if (files.length === 0) return 'no script file with this basename exists';
  const unowned = files.filter(
    (rel) =>
      !owningCommands().some(
        (cmd) => cmd.includes(rel) || cmd.includes(basename),
      ),
  );
  if (unowned.length > 0) {
    return `${unowned[0]} is not referenced by any package.json script or verify.suites step`;
  }
  return null;
}

function proofSingleProcessGate(relPath) {
  const p = normalize(relPath);
  const abs = path.join(ROOT, p);
  if (!existsSync(abs)) return 'file does not exist (stale)';
  if (!SCRIPT_SURFACE.test(p) || !p.endsWith('.mjs')) {
    return 'must be a .mjs file under scripts/ or orchestrators/';
  }
  if (
    !owningCommands().some(
      (cmd) => cmd.includes(p) || cmd.includes(path.posix.basename(p)),
    )
  ) {
    return 'not referenced by any package.json script or verify.suites step';
  }
  const source = readFileSync(abs, 'utf8');
  if (/script-orchestrator|run-script-plan|verify-step-runner/.test(source)) {
    return 'orchestrates other gates - it is not a single-process gate';
  }
  return null;
}

function proofDependencyAllowlist(obj) {
  if (obj === undefined) return;
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) {
    violations.push('gateConfig.dependencyVersions.allowlist: must be an object mapping dep name to reason');
    return;
  }
  for (const [name, reason] of Object.entries(obj)) {
    if (name.trim() === '' || typeof reason !== 'string' || reason.trim() === '') {
      violations.push(`gateConfig.dependencyVersions.allowlist["${name}"]: needs non-empty name and reason`);
    }
  }
  // Semantic proof (duplication must be forced) is owned by
  // check-dependency-versions.mjs - the category's deterministic gate.
}

// Glob -> RegExp for the jscpd --ignore subset (* ? **), matched against
// repo-relative posix paths.
function globToRegExp(glob) {
  let out = '';
  for (let i = 0; i < glob.length; i += 1) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        out += '.*';
        i += 1;
        if (glob[i + 1] === '/') i += 1;
      } else {
        out += '[^/]*';
      }
    } else if (c === '?') {
      out += '[^/]';
    } else {
      out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${out}$`);
}

function proofDuplicateIgnore(pattern) {
  if (pattern === '*' || pattern === '**' || pattern === '**/*') {
    return 'matches the entire scan surface - not a scoped exemption';
  }
  let re;
  try {
    re = globToRegExp(pattern);
  } catch {
    return 'is not a valid glob pattern';
  }
  const matches = allFiles().filter((rel) => re.test(rel));
  if (matches.length === 0) return 'matches no file in the repo (stale)';
  if (matches.length >= allFiles().length) {
    return 'matches every file in the repo';
  }
  return null;
}

function proofLintStagedIgnore(substr) {
  const matches = allFiles().filter((rel) => rel.includes(substr));
  if (matches.length === 0) return 'matches no file in the repo (stale)';
  // Every ignored file must be a surface fast tools cannot own: generated
  // marker, sync-managed, or a non-lintable extension/dir.
  const handSource = matches.filter((rel) => {
    if (!LINTABLE_EXT.test(rel)) return false;
    if (hasGeneratedMarker(rel)) return false;
    if (isExemptPath(rel)) return false;
    return true;
  });
  if (handSource.length > 0) {
    return `would skip hand-written source ${handSource[0]} - fix the file or scope the ignore`;
  }
  return null;
}

function proofDataLiteralFragment(fragment) {
  if (fragment === '') return 'must be a non-empty path fragment';
  const matches = allFiles().filter((rel) => rel.includes(fragment));
  if (matches.length === 0) {
    return 'occurs in no repo path (stale - delete it)';
  }
  return null;
}

// ------------------------------------------------------------------ run

const cfg = gateConfig();
checkArray('newCodeTests.exemptSegments', cfg.newCodeTests?.exemptSegments, proofExemptSegments);
checkArray(
  'newCodeTests.infrastructureScripts',
  cfg.newCodeTests?.infrastructureScripts,
  proofInfrastructureScript,
);
checkArray(
  'scriptOrchestration.singleProcessGates',
  cfg.scriptOrchestration?.singleProcessGates,
  proofSingleProcessGate,
);
checkArray('duplicateCode.ignore', cfg.duplicateCode?.ignore, proofDuplicateIgnore);
checkArray('lintStaged.ignore', cfg.lintStaged?.ignore, proofLintStagedIgnore);
checkArray(
  'dataLiterals.exemptFragments',
  cfg.dataLiterals?.exemptFragments,
  proofDataLiteralFragment,
);
proofDependencyAllowlist(cfg.dependencyVersions?.allowlist);

if (violations.length > 0) {
  log.error('gateConfig exemptions failed their deterministic proof:');
  for (const v of violations) log.error(`  ${v}`);
  process.exit(1);
}
log.info('check-gate-exemptions: all gateConfig exemptions proven');
