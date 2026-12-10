import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { ROOT } from './check-gate-lib.mjs';
import { gateConfig } from './gate-config.mjs';
import { createLogger } from './logger.mjs';
import {
  clusterKey,
  collectDeclarations,
  keyMapKeySets,
} from './vocabulary-ast.mjs';
import { walk } from './walk.mjs';

// Closed string vocabularies (enums) must have exactly ONE canonical
// declaration: an `as const` array in the domain types module. Union types,
// zod schemas, option lists, and i18n maps derive from it. jscpd cannot see
// this defect class - the same values re-declared in different syntactic
// forms are not textual clones. This check parses the TypeScript AST and
// fails when one normalized literal set is declared in more than one place
// within a workspace.
//
// Declaration forms detected (see vocabAst.mjs):
//   union - `type X = 'a' | 'b'` or inline `kind: 'a' | 'b'` property types
//   array - `const X = ['a', 'b']` (as const / annotated / plain)
//   zod   - `z.enum(['a', 'b'])` literal lists (z.enum(IDENT) is derived)
//
// Clustering is per workspace (apps/<name>, packages/<name>) so legitimately
// separate vocabularies in different packages do not collide.

const log = createLogger('check-vocabulary');
// standards.config.json -> gateConfig.vocabulary.scanRoots overrides the
// monorepo default ('apps', 'packages').
const SCAN_ROOTS = Array.isArray(gateConfig().vocabulary?.scanRoots)
  ? gateConfig().vocabulary.scanRoots
  : ['apps', 'packages'];
// Auto-generated artifacts (e.g. openapi-typescript output) are themselves
// single-sourced from their upstream spec - not hand-maintained vocab.
const isSourceFile = (file) => /\.tsx?$/.test(file) && !file.endsWith('.d.ts');
const EXCLUDED_KEYMAP_PATH = /[/\\]locales[/\\]/;

function workspaceOf(relPath) {
  const parts = relPath.split(path.sep);
  if (parts[0] === 'apps' || parts[0] === 'packages') {
    return `${parts[0]}/${parts[1]}`;
  }
  return '(root)';
}

const allSites = [];
const allKeyMaps = [];

for (const scanRoot of SCAN_ROOTS) {
  const absRoot = path.join(ROOT, scanRoot);
  // Missing scan roots mean the repo has no workspaces of that kind - skip
  // rather than crash on layouts the gate was not pointed at.
  if (!existsSync(absRoot)) continue;
  for (const file of walk(absRoot, isSourceFile)) {
    const relPath = path.relative(ROOT, file);
    const text = readFileSync(file, 'utf8');
    const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sourceFile = ts.createSourceFile(
      relPath,
      text,
      ts.ScriptTarget.Latest,
      true,
      kind,
    );
    allSites.push(...collectDeclarations(sourceFile, relPath));
    if (!EXCLUDED_KEYMAP_PATH.test(relPath)) {
      allKeyMaps.push({
        relPath,
        sets: keyMapKeySets(sourceFile),
      });
    }
  }
}

const clusters = new Map();
for (const site of allSites) {
  const ws = workspaceOf(site.relPath);
  const key = `${ws}${clusterKey(site.values)}`;
  if (!clusters.has(key)) {
    clusters.set(key, { ws, values: site.values, sites: [] });
  }
  clusters.get(key).sites.push(site);
}

const violations = [...clusters.values()].filter((c) => c.sites.length > 1);
const warns = [];
for (const cluster of violations) {
  const display = [...new Set(cluster.values)].toSorted().join(', ');
  log.info(
    `\nVocabulary declared ${cluster.sites.length}x (${cluster.ws}): ${display}`,
  );
  for (const site of cluster.sites) {
    log.info(`  ${site.relPath}:${site.line}  [${site.form}] ${site.name}`);
  }
}

// WARN tier: key-map literals that mirror a known vocabulary (e.g. an i18n
// type block re-listing enum keys). Non-fatal but printed for visibility.
const clusterKeysByWs = new Map();
for (const cluster of clusters.values()) {
  if (!clusterKeysByWs.has(cluster.ws))
    clusterKeysByWs.set(cluster.ws, new Set());
  clusterKeysByWs.get(cluster.ws).add(clusterKey(cluster.values));
}
// WARN tier targets only the Translation interface files - component-level
// Record<Enum, ...> label maps are the sanctioned derived pattern, not noise.
const KEYMAP_WATCH = /[/\\]types[/\\]i18n\.tsx?$/;
for (const { relPath, sets } of allKeyMaps) {
  if (!KEYMAP_WATCH.test(relPath)) continue;
  const ws = workspaceOf(relPath);
  const known = clusterKeysByWs.get(ws);
  if (!known) continue;
  for (const set of sets) {
    if (known.has(set.key)) {
      warns.push(`${relPath}:${set.line}`);
    }
  }
}

if (warns.length > 0) {
  log.info(
    '\nWARN: key-maps mirroring a declared vocabulary (prefer Record<Enum, string>):',
  );
  for (const w of warns) log.info(`  ${w}`);
}

if (violations.length > 0) {
  log.error(
    `\n${violations.length} vocabulary cluster(s) declared more than once. ` +
      'Keep ONE `as const` array in the domain types module and derive ' +
      'types (typeof X[number]), zod (z.enum(X)), and i18n maps (Record<X, string>) from it.',
  );
  process.exit(1);
}

log.info(
  `Vocab check OK (${allSites.length} declarations, ${clusters.size} vocabularies).`,
);
