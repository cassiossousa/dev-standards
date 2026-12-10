// The single deterministic gate for every declared exemption. Two stores,
// one proof contract - a `reason` string is documentation for humans,
// never proof:
//
//   .regression-gate-allowlist.json - every entry must mechanically prove
//     its declared `category`:
//       covered-elsewhere - an asserting spec import-reaches the file, or
//         the file is itself a spec with a real assertion.
//       entrypoint        - app bootstrap file (main/index/entry basename
//         at a src root) referenced by index.html or a package.json
//         entry field.
//   standards.config.json gateConfig - every exemption key is proven by
//     proveGateConfigExemptions (gate-exemptions.mjs).
//
// Stale entries/exemptions (path no longer exists) fail - delete them.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { proveGateConfigExemptions } from './gate-exemptions.mjs';
import { createLogger } from './logger.mjs';
import { ALLOWLIST_CATEGORIES, parseAllowlist } from './new-code/allowlist.mjs';
import { createAssertionChecker } from './new-code/evaluate.mjs';
import { allSpecFiles, importCoveredFiles } from './new-code/imports.mjs';
import { isExemptPath, isTestFilePath } from './new-code/targets.mjs';
import { resolveRootArg } from './repo-root.mjs';
import {
  listFilesUnder,
  normalizeRelPath,
  readJsonSafe,
} from './repo-scan.mjs';

const log = createLogger('confirm-allowlist');
const ROOT = resolveRootArg();
const ALLOWLIST_NAME = '.regression-gate-allowlist.json';
const ENTRYPOINT_BASENAMES = new Set(['main', 'index', 'entry', 'bootstrap']);

function isDirEntry(p) {
  return p.endsWith('/');
}

function absFor(p) {
  return path.join(ROOT, p.replace(/\/$/, ''));
}

function existsInTree(p) {
  return existsSync(absFor(p));
}

// Resolve the concrete repo-relative files an entry claims.
function entryFiles(p) {
  const norm = normalizeRelPath(p);
  if (!isDirEntry(norm)) return existsInTree(norm) ? [norm] : [];
  return listFilesUnder(ROOT, norm).filter(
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

// Entrypoints sit directly under a src/ root: src/main.tsx or
// apps/<app>/src/main.tsx - never deep in feature code.
const ENTRYPOINT_AT_SRC_ROOT =
  /^(?:src\/[^/]+|apps\/[^/]+\/src\/[^/]+)\.[cm]?[jt]sx?$/;

function proofEntrypoint(root, entry) {
  const p = normalizeRelPath(entry.path);
  if (isDirEntry(p))
    return 'entrypoint entries must name a file, not a directory';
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
  const htmlFiles = listFilesUnder(ROOT, '').filter((rel) =>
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
  const pkg = readJsonSafe(ROOT, 'package.json');
  const pkgRef = ['main', 'module', 'browser']
    .map((k) => pkg?.[k])
    .some(
      (v) =>
        typeof v === 'string' && (v.includes(p) || v.includes(srcRelative)),
    );
  if (!referenced && !pkgRef) {
    return `${p} is not referenced by index.html or package.json entry fields`;
  }
  return null;
}

const PROOFS = {
  'covered-elsewhere': (root, entry, ctx) =>
    proofCoveredElsewhere(root, entry, ctx.covered),
  entrypoint: (root, entry) => proofEntrypoint(root, entry),
};

// -----------------------------------------------------------------------

const allowlistPath = path.join(ROOT, ALLOWLIST_NAME);
const violations = [];
const stale = [];
let entryCount = 0;

if (!existsSync(allowlistPath)) {
  log.info('confirm-allowlist: no allowlist file');
} else {
  const parsed = parseAllowlist(ROOT, allowlistPath);
  violations.push(...parsed.errors);
  if (parsed.errors.length === 0) {
    const { entries } = parsed;
    entryCount = entries.length;
    if (entries.length === 0) {
      log.info('confirm-allowlist: empty allowlist');
    } else {
      const ctx = {
        hasAssertion: createAssertionChecker(ROOT),
        covered: null,
      };
      // Lazily compute the import-covered set only when a covered-elsewhere
      // entry exists - the walk is the expensive part of this gate.
      const needsCoverage = entries.some(
        (e) => e.category === 'covered-elsewhere',
      );
      if (needsCoverage) {
        ctx.covered = importCoveredFiles(
          ROOT,
          allSpecFiles(ROOT),
          ctx.hasAssertion,
        );
      }

      const seen = new Set();
      for (const entry of entries) {
        const norm = normalizeRelPath(entry.path);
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
        // Stale-but-existing check for file entries is covered above;
        // directory entries that match no files are also stale.
        const files = entryFiles(norm);
        if (files.length === 0 && !isTestFilePath(norm)) {
          stale.push(norm);
          continue;
        }
        const fail = PROOFS[entry.category](ROOT, entry, ctx);
        if (fail !== null)
          violations.push(`${norm} [${entry.category}]: ${fail}`);
      }
    }
  }
}

// gateConfig exemptions are proven unconditionally - they do not depend on
// the allowlist file existing.
violations.push(...proveGateConfigExemptions(ROOT));

for (const s of stale) {
  log.error(`Stale allowlist entry (delete it): ${s}`);
}
if (violations.length > 0) {
  log.error('Exemptions failed their deterministic proof:');
  for (const v of violations) log.error(`  ${v}`);
}
if (stale.length > 0 || violations.length > 0) process.exit(1);
log.info(
  `confirm-allowlist: ${entryCount} allowlist entr${entryCount === 1 ? 'y' : 'ies'} + gateConfig exemptions proven`,
);
