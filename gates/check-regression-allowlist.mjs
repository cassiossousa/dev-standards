// The single deterministic gate for the .regression-gate-allowlist.json
// category: every entry must mechanically prove its declared `category`.
// Free-text `reason` is documentation for humans - never proof.
//
// Category proofs (all deterministic, filesystem + TS AST only):
//   covered-elsewhere - an asserting spec import-reaches the file, or the
//     file is itself a spec with a real assertion.
//   entrypoint        - app bootstrap file (main/index/entry basename at a
//     src root) referenced by index.html or a package.json entry field.
//   manual-ops        - executable tool under scripts//tools//ops/ with a
//     shebang or a package.json script that invokes it.
//   types-only        - pure type module / re-export barrel / .d.ts per
//     the TS AST helpers.
//   verify-step       - path or basename is referenced by a package.json
//     script or standards.config.json verify.suites step, i.e. an owning
//     gate already proves the surface in CI.
//
// Stale entries (path no longer exists) fail - delete them.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createLogger } from './logger.mjs';
import { resolveRootArg } from './repo-root.mjs';
import {
  ALLOWLIST_CATEGORIES,
  parseAllowlist,
} from './new-code/allowlist.mjs';
import { fileHasRealAssertion } from './new-code/assertions.mjs';
import { createAssertionChecker } from './new-code/evaluate.mjs';
import { allSpecFiles, importCoveredFiles } from './new-code/imports.mjs';
import { isExemptPath, isTestFilePath } from './new-code/targets.mjs';
import {
  isPureReexportBarrel,
  isPureTypeModule,
} from './new-code/ts-ast-helpers.mjs';

const log = createLogger('check-regression-allowlist');
const ROOT = resolveRootArg();
const ALLOWLIST_NAME = '.regression-gate-allowlist.json';
const ENTRYPOINT_BASENAMES = new Set([
  'main',
  'index',
  'entry',
  'bootstrap',
]);
const OPS_DIRS = new Set(['scripts', 'tools', 'ops', 'bin']);
const OPS_EXT = /\.(?:[cm]?js|ts|py|sh|ps1)$/i;

function normalize(p) {
  return p.replace(/\\/g, '/').replace(/^\.\//, '');
}

function isDirEntry(p) {
  return p.endsWith('/');
}

function absFor(p) {
  return path.join(ROOT, p.replace(/\/$/, ''));
}

function existsInTree(p) {
  return existsSync(absFor(p));
}

function readJsonSafe(rel) {
  try {
    return JSON.parse(readFileSync(path.join(ROOT, rel), 'utf8'));
  } catch {
    return null;
  }
}

function listFilesUnder(relDir) {
  const out = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const abs = path.join(dir, ent.name);
      const rel = normalize(path.relative(ROOT, abs));
      if (ent.isDirectory()) {
        if (!isExemptPath(`${rel}/`)) walk(abs);
      } else {
        out.push(rel);
      }
    }
  };
  walk(absFor(relDir));
  return out;
}

// Resolve the concrete repo-relative files an entry claims.
function entryFiles(p) {
  const norm = normalize(p);
  if (!isDirEntry(norm)) return existsInTree(norm) ? [norm] : [];
  return listFilesUnder(norm).filter(
    (rel) => !isExemptPath(rel) && !isTestFilePath(rel),
  );
}

// ----- category proofs -------------------------------------------------

function proofCoveredElsewhere(root, entry, coveredSet) {
  const files = entryFiles(entry.path);
  if (files.length === 0) return 'no existing files match this entry';
  const uncovered = files.filter((rel) => !coveredSet.has(rel));
  if (uncovered.length > 0) {
    return `${uncovered.length} file(s) not reached by any asserting spec: ${uncovered.slice(0, 3).join(', ')}`;
  }
  return null;
}

function packageJsonScripts(root) {
  const pkg = readJsonSafe('package.json');
  return pkg && typeof pkg.scripts === 'object' ? pkg.scripts : {};
}

function verifySuiteSteps(root) {
  const cfg = readJsonSafe('standards.config.json');
  const suites = cfg?.gateConfig?.verify?.suites ?? cfg?.verify?.suites;
  const steps = [];
  const collect = (node) => {
    if (typeof node === 'string') steps.push(node);
    else if (Array.isArray(node)) node.forEach(collect);
    else if (node && typeof node === 'object') {
      for (const v of Object.values(node)) collect(v);
    }
  };
  collect(suites);
  return steps;
}

// Entrypoints sit directly under a src/ root: src/main.tsx or
// apps/<app>/src/main.tsx - never deep in feature code.
const ENTRYPOINT_AT_SRC_ROOT = /^(?:src\/[^/]+|apps\/[^/]+\/src\/[^/]+)\.[cm]?[jt]sx?$/;

function proofEntrypoint(root, entry) {
  const p = normalize(entry.path);
  if (isDirEntry(p)) return 'entrypoint entries must name a file, not a directory';
  const abs = absFor(p);
  if (!existsSync(abs)) return null; // staleness handled by caller
  const base = path.basename(p).replace(/\.[^.]+$/, '');
  if (!ENTRYPOINT_BASENAMES.has(base)) {
    return `${p} basename is not an entrypoint name`;
  }
  if (!ENTRYPOINT_AT_SRC_ROOT.test(p)) {
    return `${p} is not directly under a src/ root`;
  }
  // Owning proof: referenced by index.html (src-relative specifier) or a
  // package.json entry field.
  const srcRelative = p.replace(/^apps\/[^/]+\//, '');
  const htmlFiles = listFilesUnder('').filter((rel) =>
    /(^|\/)index\.html$/.test(rel),
  );
  const referenced = htmlFiles.some((rel) => {
    try {
      const html = readFileSync(path.join(root, rel), 'utf8');
      return html.includes(p) || html.includes(srcRelative);
    } catch {
      return false;
    }
  });
  const pkg = readJsonSafe('package.json');
  const pkgRef = ['main', 'module', 'browser']
    .map((k) => pkg?.[k])
    .some((v) => typeof v === 'string' && (v.includes(p) || v.includes(srcRelative)));
  if (!referenced && !pkgRef) {
    return `${p} is not referenced by index.html or package.json entry fields`;
  }
  return null;
}

function proofManualOps(root, entry) {
  const p = normalize(entry.path);
  if (isDirEntry(p)) return 'manual-ops entries must name a file';
  const segments = p.split('/');
  const inOpsDir = segments.some((s) => OPS_DIRS.has(s));
  if (!inOpsDir || !OPS_EXT.test(p)) {
    return `${p} is not an executable under scripts//tools//ops//bin/`;
  }
  const abs = absFor(p);
  if (!existsSync(abs)) return null;
  let head = '';
  try {
    head = readFileSync(abs, 'utf8').slice(0, 256);
  } catch {
    return `${p} is not readable`;
  }
  const hasShebang = head.startsWith('#!');
  const base = path.basename(p);
  const inScripts = Object.values(packageJsonScripts(root)).some(
    (cmd) => typeof cmd === 'string' && cmd.includes(base),
  );
  if (!hasShebang && !inScripts) {
    return `${p} has no shebang and no package.json script invokes it`;
  }
  return null;
}

function proofTypesOnly(root, entry) {
  const p = normalize(entry.path);
  if (isDirEntry(p)) return 'types-only entries must name a file';
  const abs = absFor(p);
  if (!existsSync(abs)) return null;
  if (p.endsWith('.d.ts')) return null;
  try {
    if (isPureTypeModule(abs) || isPureReexportBarrel(abs)) return null;
  } catch {
    // fall through to failure
  }
  return `${p} is not a pure type module or re-export barrel`;
}

function proofVerifyStep(root, entry) {
  const p = normalize(entry.path);
  const base = path.basename(p);
  const haystacks = [
    ...Object.values(packageJsonScripts(root)),
    ...verifySuiteSteps(root),
  ].filter((s) => typeof s === 'string');
  const hit = haystacks.some(
    (cmd) => cmd.includes(p) || cmd.includes(base),
  );
  if (!hit) {
    return `${p} is not referenced by any package.json script or verify.suites step`;
  }
  return null;
}

const PROOFS = {
  'covered-elsewhere': (root, entry, ctx) =>
    proofCoveredElsewhere(root, entry, ctx.covered),
  entrypoint: (root, entry) => proofEntrypoint(root, entry),
  'manual-ops': (root, entry) => proofManualOps(root, entry),
  'types-only': (root, entry) => proofTypesOnly(root, entry),
  'verify-step': (root, entry) => proofVerifyStep(root, entry),
};

// -----------------------------------------------------------------------

const allowlistPath = path.join(ROOT, ALLOWLIST_NAME);
if (!existsSync(allowlistPath)) {
  log.info('check-regression-allowlist: no allowlist file - nothing to prove');
  process.exit(0);
}

const { entries, errors } = parseAllowlist(ROOT, allowlistPath);
const violations = [...errors];
if (errors.length > 0) {
  log.error(`${ALLOWLIST_NAME} is malformed:`);
  for (const e of errors) log.error(`  ${e}`);
  process.exit(1);
}
if (entries.length === 0) {
  log.info('check-regression-allowlist: empty allowlist - clean');
  process.exit(0);
}

const ctx = {
  hasAssertion: createAssertionChecker(ROOT),
  covered: null,
};
// Lazily compute the import-covered set only when a covered-elsewhere
// entry exists - the walk is the expensive part of this gate.
const needsCoverage = entries.some((e) => e.category === 'covered-elsewhere');
if (needsCoverage) {
  ctx.covered = importCoveredFiles(ROOT, allSpecFiles(ROOT), ctx.hasAssertion);
}

const stale = [];
const seen = new Set();
for (const entry of entries) {
  const norm = normalize(entry.path);
  const key = `${entry.scope ?? '*'}|${norm}`;
  if (seen.has(key)) {
    violations.push(`duplicate entry: ${norm}`);
    continue;
  }
  seen.add(key);
  if (!existsInTree(norm)) {
    stale.push(norm);
    continue;
  }
  if (!ALLOWLIST_CATEGORIES.includes(entry.category)) {
    violations.push(`${norm}: unknown category "${entry.category}"`);
    continue;
  }
  // Stale-but-existing check for file entries is covered above; directory
  // entries that match no files are also stale.
  const files = entryFiles(norm);
  if (files.length === 0 && !isTestFilePath(norm)) {
    stale.push(norm);
    continue;
  }
  const fail = PROOFS[entry.category](ROOT, entry, ctx);
  if (fail !== null) violations.push(`${norm} [${entry.category}]: ${fail}`);
}

for (const s of stale) {
  log.error(`Stale allowlist entry (delete it): ${s}`);
}
if (violations.length > 0) {
  log.error('Allowlist entries failed their category proof:');
  for (const v of violations) log.error(`  ${v}`);
}
if (stale.length > 0 || violations.length > 0) process.exit(1);
log.info(
  `check-regression-allowlist: ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'} proven`,
);
