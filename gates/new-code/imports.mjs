// Import-graph coverage for check-new-code-tests: a changed spec file with
// a real assertion covers every source file it can reach through static
// imports (direct or transitive). This is stronger evidence than the
// same-stem name match - the spec must actually import the target.
// Deterministic: filesystem + TS AST only, no jest run, no network.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { gateConfig } from '../gate-config.mjs';
import {
  isExemptPath,
  scriptKindFor,
  workspaceSourceRoot,
} from './targets.mjs';

const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const RESOLVE_EXTS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];

function isModuleEdge(statement) {
  return (
    (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) &&
    statement.moduleSpecifier !== undefined &&
    ts.isStringLiteral(statement.moduleSpecifier)
  );
}

function isTypeOnlyEdge(statement) {
  return ts.isImportDeclaration(statement)
    ? statement.importClause?.isTypeOnly === true
    : statement.isTypeOnly === true;
}

// Runtime module specifier of an import/export declaration, or null.
// Type-only edges are erased at runtime - they prove nothing about whether
// the spec exercises the module.
function runtimeSpecifier(statement) {
  if (!isModuleEdge(statement) || isTypeOnlyEdge(statement)) return null;
  return statement.moduleSpecifier.text;
}

function moduleSpecifiers(rel, root) {
  const abs = path.join(root, rel);
  const sourceFile = ts.createSourceFile(
    abs,
    readFileSync(abs, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(rel),
  );
  return sourceFile.statements
    .map(runtimeSpecifier)
    .filter((spec) => spec !== null);
}

function isFile(root, rel) {
  try {
    return statSync(path.join(root, rel)).isFile();
  } catch {
    return false;
  }
}

function firstExisting(root, bases) {
  for (const base of bases) {
    const candidates = [base, ...RESOLVE_EXTS.map((ext) => base + ext)];
    for (const ext of RESOLVE_EXTS) {
      candidates.push(`${base}/index${ext}`);
    }
    for (const candidate of candidates) {
      if (isFile(root, candidate)) return candidate;
    }
  }
  return null;
}

// Scoped workspace specifiers (@<scope>/<pkg>/<sub>) resolve through the
// package directory name - covers the `exports` subpaths apps consume
// instead of relative imports. The scope segment is ignored: workspace
// layouts name the directory after the package, not the npm scope.
function packageSpecifierBase(spec) {
  const match = spec.match(/^@[^/]+\/([^/]+)(?:\/(.*))?$/);
  if (!match) return null;
  const [, pkg, sub] = match;
  return sub ? `packages/${pkg}/${sub}` : `packages/${pkg}`;
}

// Repo-relative resolution of one import specifier, or null when external.
export function resolveSpecifier(spec, fromRel, root) {
  const pkgBase = packageSpecifierBase(spec);
  if (pkgBase !== null) {
    return firstExisting(root, [pkgBase]);
  }
  if (spec.startsWith('@/')) {
    const ws = workspaceSourceRoot(fromRel);
    const rest = spec.slice(2);
    return firstExisting(root, [`${ws}${rest}`, `${ws}src/${rest}`]);
  }
  if (!spec.startsWith('./') && !spec.startsWith('../')) return null;
  const base = path.posix.normalize(
    path.posix.join(path.posix.dirname(fromRel), spec),
  );
  return firstExisting(root, [base]);
}

function specifiersOf(rel, root, cache) {
  if (!cache.has(rel)) {
    cache.set(rel, moduleSpecifiers(rel, root));
  }
  return cache.get(rel);
}

function reachableFrom(specRel, root, cache) {
  const seen = new Set([specRel]);
  const queue = [specRel];
  while (queue.length > 0) {
    const rel = queue.pop();
    for (const spec of specifiersOf(rel, root, cache)) {
      const resolved = resolveSpecifier(spec, rel, root);
      if (resolved !== null && !seen.has(resolved) && !isExemptPath(resolved)) {
        seen.add(resolved);
        queue.push(resolved);
      }
    }
  }
  return seen;
}

function specWalkTops() {
  const configured = gateConfig().newCodeTests?.specWalkDirs;
  return Array.isArray(configured)
    ? configured
    : ['apps', 'packages', 'scripts', 'orchestrators'];
}

// Walk every file under the spec walk tops, skipping exempt dirs, and hand
// each repo-relative file to `visit`.
function walkFiles(root, visit) {
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      const rel = path.relative(root, abs).split(path.sep).join('/');
      if (entry.isDirectory()) {
        if (!isExemptPath(`${rel}/`)) walk(abs);
      } else {
        visit(rel, entry.name);
      }
    }
  };
  for (const top of specWalkTops()) {
    const abs = path.join(root, top);
    if (existsSync(abs)) walk(abs);
  }
}

// Every spec file on disk under the linted source surfaces - coverage by an
// existing spec counts even when the spec itself is unchanged in this diff.
// Layer 2 (diff coverage) is what proves the *changed lines* actually ran.
export function allSpecFiles(root) {
  const specs = [];
  walkFiles(root, (rel, name) => {
    if (TEST_FILE.test(name) && !isExemptPath(rel)) specs.push(rel);
  });
  return specs.toSorted();
}

const SCRIPT_SURFACE = /^(?:scripts|orchestrators)\//;
const SCRIPT_FILE = /\.(?:[cm]?js|ts)$/;

function isScriptSource(rel, name) {
  return (
    SCRIPT_SURFACE.test(rel) &&
    SCRIPT_FILE.test(name) &&
    !TEST_FILE.test(name) &&
    !isExemptPath(rel)
  );
}

// basename -> repo-relative script files, for reference coverage: hook and
// gate specs exercise their target through a spawned subprocess, so no
// static import edge exists for the import graph to follow.
function scriptFilesByBasename(root) {
  const byBase = new Map();
  walkFiles(root, (rel, name) => {
    if (isScriptSource(rel, name)) {
      const list = byBase.get(name) ?? [];
      list.push(rel);
      byBase.set(name, list);
    }
  });
  return byBase;
}

function quoted(text, value) {
  return (
    text.includes(`'${value}'`) ||
    text.includes(`"${value}"`) ||
    text.includes(`\`${value}\``) ||
    // Path-qualified literals ('scripts/x.mjs', './x.mjs') name the same
    // basename - specs conventionally store the repo-relative path.
    text.includes(`/${value}'`) ||
    text.includes(`/${value}"`) ||
    text.includes(`/${value}\``)
  );
}

// Set of repo-relative files reachable from spec files that contain a real
// assertion. `hasAssertion(rel)` decides whether a spec counts. Script
// files additionally count as covered when an asserting spec names their
// basename as a string literal - the subprocess-test convention used by
// hook and CLI gate specs.
function addScriptCoverage(text, byBase, covered) {
  const hits = [...byBase.entries()].filter(([base]) => quoted(text, base));
  for (const [, targets] of hits) {
    for (const target of targets) covered.add(target);
  }
}

export function importCoveredFiles(root, specRels, hasAssertion) {
  const covered = new Set();
  const cache = new Map();
  const asserting = specRels.filter(
    (rel) => hasAssertion(rel) && isFile(root, rel),
  );
  for (const rel of asserting) {
    for (const reached of reachableFrom(rel, root, cache)) {
      covered.add(reached);
    }
  }
  const byBase = scriptFilesByBasename(root);
  for (const rel of asserting) {
    const text = readFileSync(path.join(root, rel), 'utf8');
    addScriptCoverage(text, byBase, covered);
  }
  return covered;
}
