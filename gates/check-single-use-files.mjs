#!/usr/bin/env node
// check-single-use-files.mjs - helper-sprawl gate: a helper-named module
// must have at least two consumer files. Line-cap and dead-code gates
// reward extracting single-use helpers (`fooParts.tsx`, `jobHelpers.ts`,
// `utils/x.ts`) that are really just inlined code with extra steps;
// AGENTS.md already bans the pattern, this makes it deterministic.
// Repo-wide, not diff-scoped: a gate that only judges new files lets
// existing sprawl stand forever, so every helper-named module in scope
// must earn its keep or be inlined/deleted.
//
// "Helper-named" is a filename/directory heuristic, configurable via
// standards.config.json -> gateConfig.singleUseFiles:
//   namePattern  regex source matched against the basename
//                (default: helpers|utils|fixtures|factories|parts|
//                 shared|common|hooks as a suffix before the extension)
//   dirNames     directory segments that mark helper territory
//                (default: same keyword set, matched as whole segments)
//   scope        workspace groups scanned for targets
//                (default ['apps', 'packages'], <group>/<ws>/src/ trees)
//   scopeDirs    extra repo-relative directory prefixes scanned for
//                targets (e.g. ['scripts', 'orchestrators']); files under
//                them are targets when helper-named, and dirNames match
//                segments below the prefix. JS-family extensions
//                (.js/.jsx/.mjs/.cjs/.mts/.cts) are scanned repo-wide as
//                consumers and are eligible targets inside scope.
//   minConsumers consumer files required (default 2)
//   allow        repo-relative paths exempted after review
//   symbolScope  repo-relative prefixes where the R2 symbol rule applies
//                (default: every in-scope non-test file)
//   symbolExempt repo-relative prefixes exempt from the R2 symbol rule
//                (boundary layers: entrypoints, barrels, route shells)
//   symbolReportOnly  print R2 violations without failing (adoption ramp;
//                R1 file violations still fail unless reportOnly)
//   reportOnly   print violations, exit 0 (adoption ramp)
//
// Two rules share one import graph:
//   R1 helper modules - a helper-named module must have >= minConsumers
//     consumer files importing at least one export as a VALUE. Type-only
//     imports (`import type`, `import { type X }`) never satisfy R1; a
//     pure type module falls back to counting type consumers.
//   R2 single-consumer symbols - a locally declared, non-type export
//     whose module has exactly ONE production consumer file is
//     inlined-code-with-extra-steps at symbol granularity: the whole
//     module exists to serve that caller, so its exports are that
//     caller's private logic living in the wrong file. Test files do
//     not count for R2 (white-box specs may poke internals). A symbol
//     with a single consumer inside a SHARED module (>= 2 consumer
//     files) is fine - the module earns its keep and export granularity
//     is normal API surface. UI units are exempt by convention: a
//     PascalCase export in a .tsx/.jsx file is a component and a
//     `use[A-Z]` export is a hook - single-use UI units are idiomatic
//     vertical-slice structure, not sprawl. Pass-through re-exports
//     (`export {x} from`, `export *`, import-then-export) are not R2
//     targets - the underlying module's symbol carries the rule.
//
// Consumers are counted through the TypeScript import graph: direct
// importers plus anyone reaching the file through re-export edges
// (named, `export *`, `export * as ns`, local `export {x}` aliases of
// imports). Namespace and side-effect imports count. Each consumer edge
// records whether the import was type-only, so `import type {T}` pads a
// module's type-consumer set without inflating its value-consumer set.
// Star re-exports propagate conservatively: a consumer of
// `export * from './a'` is attributed to every name `a` exports, which
// can only over-count, never under-count.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { ROOT, scanEntries } from './check-gate-lib.mjs';
import { gateConfig } from './gate-config.mjs';
import { createLogger } from './logger.mjs';

const log = createLogger('check-single-use-files');

const cfg = gateConfig().singleUseFiles ?? {};
const MIN_CONSUMERS =
  Number.isInteger(cfg.minConsumers) && cfg.minConsumers > 0
    ? cfg.minConsumers
    : 2;
const REPORT_ONLY = cfg.reportOnly === true;
const ALLOW = new Set(
  Array.isArray(cfg.allow)
    ? cfg.allow.filter((e) => typeof e === 'string')
    : [],
);
const SYMBOL_EXEMPT = (
  Array.isArray(cfg.symbolExempt) ? cfg.symbolExempt : []
).filter((e) => typeof e === 'string' && e !== '');
const SYMBOL_SCOPE = (
  Array.isArray(cfg.symbolScope) ? cfg.symbolScope : []
).filter((e) => typeof e === 'string' && e !== '');
const SYMBOL_REPORT_ONLY = cfg.symbolReportOnly === true;
const SCOPE_GROUPS = Array.isArray(cfg.scope)
  ? cfg.scope.filter((s) => typeof s === 'string')
  : ['apps', 'packages'];
const SCOPE_DIRS = Array.isArray(cfg.scopeDirs)
  ? cfg.scopeDirs.filter((s) => typeof s === 'string' && s !== '')
  : [];
const NAME_PATTERN = new RegExp(
  typeof cfg.namePattern === 'string'
    ? cfg.namePattern
    : '(?:helpers?|utils?|fixtures?|factories|parts|shared|common|hooks?)' +
        '\\.[cm]?[jt]sx?$',
  'i',
);
const DIR_NAMES = new Set(
  Array.isArray(cfg.dirNames) && cfg.dirNames.length > 0
    ? cfg.dirNames.map((d) => String(d).toLowerCase())
    : [
        'helpers',
        'helper',
        'utils',
        'util',
        'fixtures',
        'fixture',
        'factories',
        'factory',
        'parts',
        'shared',
        'common',
        'hooks',
      ],
);

const TEST_FILE = /\.(?:spec|test|stories)\.[cm]?[jt]sx?$/;
const FIXTURE_FILE = /Fixture\.[cm]?[jt]sx?$/;
const TEST_SEGMENTS = new Set([
  'e2e',
  'test',
  'testkit',
  '__tests__',
  '__mocks__',
  'fixtures',
  '__fixtures__',
  'testdata',
  'test-utils',
]);
const SKIP_SEGMENTS = new Set([
  'node_modules',
  'dist',
  'coverage',
  '.output',
  '.wxt',
  '.stryker-tmp',
  'generated',
]);

function isTestPath(rel) {
  if (TEST_FILE.test(rel) || FIXTURE_FILE.test(rel)) return true;
  return rel.split('/').some((seg) => TEST_SEGMENTS.has(seg));
}

const SOURCE_EXT = /\.(?:[cm]?[jt]sx?)$/;
const DECLARATION_EXT = /\.d\.[cm]?ts$/;

function scopePrefixOf(rel) {
  const m = rel.match(/^(apps|packages)\/[^/]+\/src\//);
  if (m !== null && SCOPE_GROUPS.includes(m[1])) return m[0];
  for (const d of SCOPE_DIRS) {
    const p = d.endsWith('/') ? d : `${d}/`;
    if (rel.startsWith(p)) return p;
  }
  return null;
}

function inSourceScope(rel) {
  return scopePrefixOf(rel) !== null;
}

function isHelperName(rel) {
  const base = rel.slice(rel.lastIndexOf('/') + 1);
  if (NAME_PATTERN.test(base)) return true;
  const prefix = scopePrefixOf(rel);
  if (prefix === null) return false;
  return rel
    .slice(prefix.length)
    .split('/')
    .slice(0, -1)
    .some((seg) => DIR_NAMES.has(seg.toLowerCase()));
}

function isTarget(rel) {
  if (!SOURCE_EXT.test(rel) || DECLARATION_EXT.test(rel)) return false;
  if (!inSourceScope(rel) || isTestPath(rel)) return false;
  return isHelperName(rel);
}

// ---------- module resolution (import specifier -> scanned file) ----------

const tsconfigCache = new Map();

function compilerOptionsFor(file) {
  let dir = path.dirname(file);
  for (;;) {
    const candidate = path.join(dir, 'tsconfig.json');
    if (existsSync(candidate)) {
      if (!tsconfigCache.has(candidate)) {
        try {
          const read = ts.readConfigFile(candidate, ts.sys.readFile);
          const parsed = ts.parseJsonConfigFileContent(
            read.config ?? {},
            ts.sys,
            dir,
          );
          tsconfigCache.set(candidate, parsed.options);
        } catch {
          tsconfigCache.set(candidate, null);
        }
      }
      return tsconfigCache.get(candidate) ?? {};
    }
    const parent = path.dirname(dir);
    if (parent === dir || dir === ROOT || !dir.startsWith(ROOT)) return {};
    dir = parent;
  }
}

const workspacePackages = new Map();
for (const group of ['apps', 'packages']) {
  const base = path.join(ROOT, group);
  if (!existsSync(base)) continue;
  let entries = [];
  try {
    entries = readdirSync(base, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    entries = [];
  }
  for (const entry of entries) {
    const manifest = path.join(base, entry, 'package.json');
    if (!existsSync(manifest)) continue;
    try {
      const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
      if (typeof pkg.name === 'string') {
        workspacePackages.set(pkg.name, {
          dir: path.join(base, entry),
          exports: pkg.exports ?? {},
        });
      }
    } catch (error) {
      process.stderr.write(
        `check-single-use-files: malformed manifest ${manifest}, skipping: ${error}\n`,
      );
    }
  }
}

function exportTarget(file) {
  if (typeof file !== 'string') return null;
  if (existsSync(file)) return path.normalize(file);
  for (const ext of [
    '.ts',
    '.tsx',
    '.js',
    '.jsx',
    '.mts',
    '.cts',
    '.mjs',
    '.cjs',
  ]) {
    if (existsSync(file + ext)) return path.normalize(file + ext);
  }
  for (const ext of [
    '.ts',
    '.tsx',
    '.js',
    '.jsx',
    '.mts',
    '.cts',
    '.mjs',
    '.cjs',
  ]) {
    const idx = path.join(file, `index${ext}`);
    if (existsSync(idx)) return path.normalize(idx);
  }
  return null;
}

function resolveWorkspaceSpecifier(spec) {
  const first = spec.indexOf('/');
  if (first === -1) return null;
  const second = spec.indexOf('/', first + 1);
  const pkgName = second === -1 ? spec : spec.slice(0, second);
  const subpath = second === -1 ? '.' : `.${spec.slice(second)}`;
  const pkg = workspacePackages.get(pkgName);
  if (!pkg) return null;
  const exp = pkg.exports[subpath] ?? pkg.exports['./*'];
  const target =
    typeof exp === 'string'
      ? exp
      : exp && typeof exp === 'object'
        ? (exp.import ?? exp.default ?? exp.types)
        : null;
  if (typeof target !== 'string') return null;
  return exportTarget(path.join(pkg.dir, target));
}

const resolveCache = new Map();

function resolveSpecifier(spec, importerFile) {
  const key = `${path.dirname(importerFile)}::${spec}`;
  if (resolveCache.has(key)) return resolveCache.get(key);
  let resolved = null;
  try {
    const options = compilerOptionsFor(importerFile);
    const result = ts.resolveModuleName(
      spec,
      importerFile,
      { ...options, allowJs: true },
      ts.sys,
    );
    const found = result.resolvedModule?.resolvedFileName;
    if (found && existsSync(found) && !found.endsWith('.d.ts')) {
      resolved = path.normalize(found);
    }
  } catch {
    resolved = null;
  }
  if (resolved === null) resolved = resolveWorkspaceSpecifier(spec);
  resolveCache.set(key, resolved);
  return resolved;
}

// ---------- AST extraction ----------

function bindingNames(name, out = []) {
  if (!name) return out;
  if (ts.isIdentifier(name)) {
    out.push(name.text);
    return out;
  }
  for (const el of name.elements) {
    if (el && typeof el === 'object' && 'name' in el) {
      bindingNames(el.name, out);
    }
  }
  return out;
}

function scriptKindFor(rel) {
  if (rel.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (rel.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (rel.endsWith('.ts') || rel.endsWith('.mts') || rel.endsWith('.cts')) {
    return ts.ScriptKind.TS;
  }
  return ts.ScriptKind.JS;
}

// Returns { imports, exportEdges, starSpecs, exports, exportKinds }.
// imports: [{ spec, bindings: [{exported, local, kind}], namespace,
//   kind }] - a bare `import 'x'` yields empty bindings and
//   namespace=false (side-effect); kind is 'type' for `import type`.
// exportEdges: [{ exported, spec, imported, kind }] for
//   `export ... from 'm'`; kind is 'type' for `export type`.
// starSpecs: [{ spec, kind }] for `export * from 'm'` /
//   `export type * from 'm'`.
// exports: Map exportedName -> localName (string) or null.
// exportKinds: Map exportedName -> 'value' | 'type'.
// localUses: Set of identifier texts referenced outside import/export
//   specifier positions - an imported binding absent from this set is a
//   pass-through (re-export only) or dead import and does not count its
//   importer as a consumer of the source module.
function analyzeFile(file, rel) {
  const text = readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(
    rel,
    text,
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(rel),
  );
  const imports = [];
  const exportEdges = [];
  const starSpecs = [];
  const exports = new Map();
  const exportKinds = new Map();

  const addExport = (exported, local, kind = 'value') => {
    if (!exports.has(exported)) exports.set(exported, local);
    if (!exportKinds.has(exported) || kind === 'value') {
      exportKinds.set(exported, kind);
    }
  };

  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
      const clause = st.importClause;
      const spec = st.moduleSpecifier.text;
      if (!clause) {
        imports.push({
          spec,
          bindings: [],
          namespace: false,
          kind: 'value',
        });
        continue;
      }
      const clauseTypeOnly = clause.isTypeOnly === true;
      const bindings = [];
      if (clause.name) {
        bindings.push({
          exported: 'default',
          local: clause.name.text,
          kind: clauseTypeOnly ? 'type' : 'value',
        });
      }
      const nb = clause.namedBindings;
      let namespace = false;
      const namespaceKind = clauseTypeOnly ? 'type' : 'value';
      let nsLocal;
      if (nb) {
        if (ts.isNamespaceImport(nb)) {
          namespace = true;
          nsLocal = nb.name.text;
        } else {
          for (const el of nb.elements) {
            bindings.push({
              exported: el.propertyName?.text ?? el.name.text,
              local: el.name.text,
              kind: clauseTypeOnly || el.isTypeOnly === true ? 'type' : 'value',
            });
          }
        }
      }
      imports.push({
        spec,
        bindings,
        namespace,
        kind: namespaceKind,
        localName: nsLocal,
      });
      continue;
    }

    if (ts.isExportDeclaration(st)) {
      const spec =
        st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)
          ? st.moduleSpecifier.text
          : null;
      const clause = st.exportClause;
      const declTypeOnly = st.isTypeOnly === true;
      if (spec !== null) {
        if (clause && ts.isNamedExports(clause)) {
          for (const el of clause.elements) {
            const kind =
              declTypeOnly || el.isTypeOnly === true ? 'type' : 'value';
            exportEdges.push({
              exported: el.name.text,
              spec,
              imported: el.propertyName?.text ?? el.name.text,
              kind,
            });
            if (!exportKinds.has(el.name.text) || kind === 'value') {
              exportKinds.set(el.name.text, kind);
            }
          }
        } else if (clause && ts.isNamespaceExport(clause)) {
          const kind = declTypeOnly ? 'type' : 'value';
          exportEdges.push({
            exported: clause.name.text,
            spec,
            imported: '*',
            kind,
          });
          exportKinds.set(clause.name.text, kind);
        } else if (!clause) {
          starSpecs.push({ spec, kind: declTypeOnly ? 'type' : 'value' });
        }
      } else if (clause && ts.isNamedExports(clause)) {
        for (const el of clause.elements) {
          const kind =
            declTypeOnly || el.isTypeOnly === true ? 'type' : 'value';
          addExport(el.name.text, el.propertyName?.text ?? el.name.text, kind);
        }
      }
      continue;
    }

    if (ts.isExportAssignment(st)) {
      addExport('default', null);
      continue;
    }

    if (!ts.canHaveModifiers(st)) continue;
    const mods = ts.getModifiers(st) ?? [];
    if (!mods.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
    if (mods.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)) continue;

    const nameNode = st.name;
    const isTypeDecl =
      ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st);
    const kind = isTypeDecl ? 'type' : 'value';
    if (ts.isVariableStatement(st)) {
      for (const decl of st.declarationList.declarations) {
        for (const name of bindingNames(decl.name)) {
          addExport(name, name, kind);
        }
      }
      continue;
    }
    const isDefault = mods.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
    if (nameNode && ts.isIdentifier(nameNode)) {
      addExport(isDefault ? 'default' : nameNode.text, nameNode.text, kind);
    } else if (isDefault) {
      addExport('default', null);
    }
  }

  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length > 0 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      imports.push({
        spec: node.arguments[0].text,
        bindings: [],
        namespace: true,
        kind: 'value',
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  // Local-use scan: every Identifier outside import/export declarations.
  // ExportDeclaration is skipped wholesale - `export {x}`/`export {x} from`
  // specifiers are re-export positions, not local uses (matches the Python
  // port's pass-through-binding rule). Property names and declaration
  // names can over-count a use; that only ever hides a violation, never
  // invents one.
  const localUses = new Set();
  const collectUses = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isIdentifier(node)) localUses.add(node.text);
    ts.forEachChild(node, collectUses);
  };
  collectUses(sf);

  return {
    imports,
    exportEdges,
    starSpecs,
    exports,
    exportKinds,
    localUses,
  };
}

// ---------- graph ----------

const files = new Map(); // abs path -> { rel, info }

for (const { rel, file } of scanEntries(ROOT, (r) => {
  if (!SOURCE_EXT.test(r) || DECLARATION_EXT.test(r)) return true;
  return r.split('/').some((seg) => SKIP_SEGMENTS.has(seg));
})) {
  files.set(path.normalize(file), { rel, info: analyzeFile(file, rel) });
}

const resolvedImports = new Map(); // abs importer -> [{target, bindings, namespace, kind}]
for (const [file, meta] of files) {
  const list = [];
  for (const imp of meta.info.imports) {
    const target = resolveSpecifier(imp.spec, file);
    if (target !== null && files.has(target)) {
      list.push({
        target,
        bindings: imp.bindings,
        namespace: imp.namespace,
        kind: imp.kind ?? 'value',
      });
    }
  }
  resolvedImports.set(file, list);
}

function localImportEdges(file) {
  const map = new Map();
  for (const imp of resolvedImports.get(file) ?? []) {
    for (const b of imp.bindings) {
      if (!map.has(b.local)) {
        map.set(b.local, { target: imp.target, exported: b.exported });
      }
    }
  }
  return map;
}

const edgeCache = new Map();
function resolvedEdges(file) {
  if (edgeCache.has(file)) return edgeCache.get(file);
  const meta = files.get(file);
  const named = [];
  const stars = [];
  for (const e of meta.info.exportEdges) {
    const target = resolveSpecifier(e.spec, file);
    if (target !== null && files.has(target)) named.push({ ...e, target });
  }
  for (const s of meta.info.starSpecs) {
    const target = resolveSpecifier(s.spec, file);
    if (target !== null && files.has(target)) stars.push(target);
  }
  const out = { named, stars };
  edgeCache.set(file, out);
  return out;
}

const KEY = (file, name) => `${file}::${name}`;

function exportNamesOf(meta) {
  const names = new Set(meta.info.exports.keys());
  for (const e of meta.info.exportEdges) names.add(e.exported);
  return names;
}

// usedBy: KEY(file, exportedName) -> Map<consumer rel, 'value'|'type'>.
// Consumers propagate backwards through re-export edges so a helper
// reached via `export {x} from './h'` barrels counts its real users,
// not the barrel. 'value' wins when a file imports the same name both
// ways (rare; value is the stronger claim).
const usedBy = new Map();
const sideEffectConsumers = new Map(); // abs target -> Set<consumer rel>
const queue = [];

// entries: iterable of [consumerRel, kind] pairs.
function addConsumers(file, name, entries) {
  const k = KEY(file, name);
  let map = usedBy.get(k);
  if (!map) {
    map = new Map();
    usedBy.set(k, map);
  }
  let grew = false;
  for (const [rel, kind] of entries) {
    const prev = map.get(rel);
    if (prev === undefined || (prev === 'type' && kind === 'value')) {
      map.set(rel, kind);
      grew = true;
    }
  }
  if (grew) queue.push(k);
}

function addSideEffect(target, rel) {
  let set = sideEffectConsumers.get(target);
  if (!set) {
    set = new Set();
    sideEffectConsumers.set(target, set);
  }
  set.add(rel);
}

for (const [file, meta] of files) {
  for (const imp of resolvedImports.get(file) ?? []) {
    const tmeta = files.get(imp.target);
    if (!tmeta) continue;
    if (imp.bindings.length === 0 && !imp.namespace) {
      addSideEffect(imp.target, meta.rel);
      continue;
    }
    if (imp.namespace) {
      if (
        imp.localName !== undefined &&
        !meta.info.localUses.has(imp.localName)
      ) {
        continue;
      }
      const kind = imp.kind === 'type' ? 'type' : 'value';
      for (const name of exportNamesOf(tmeta)) {
        addConsumers(imp.target, name, [[meta.rel, kind]]);
      }
      continue;
    }
    for (const b of imp.bindings) {
      if (!meta.info.localUses.has(b.local)) continue;
      addConsumers(imp.target, b.exported, [
        [meta.rel, b.kind === 'type' ? 'type' : 'value'],
      ]);
    }
  }
}

while (queue.length > 0) {
  const k = queue.pop();
  const sep = k.lastIndexOf('::');
  const file = k.slice(0, sep);
  const name = k.slice(sep + 2);
  const meta = files.get(file);
  if (!meta) continue;
  const consumers = [...(usedBy.get(k) ?? [])];
  if (consumers.length === 0) continue;

  const { named, stars } = resolvedEdges(file);
  for (const e of named) {
    if (e.exported !== name) continue;
    if (e.imported === '*') {
      const tmeta = files.get(e.target);
      if (tmeta) {
        for (const n2 of exportNamesOf(tmeta)) {
          addConsumers(e.target, n2, consumers);
        }
      }
    } else {
      addConsumers(e.target, e.imported, consumers);
    }
  }
  for (const t of stars) addConsumers(t, name, consumers);

  const local = meta.info.exports.get(name);
  if (typeof local === 'string') {
    const src = localImportEdges(file).get(local);
    if (src) addConsumers(src.target, src.exported, consumers);
  }
}

function consumerFilesOf(targetAbs) {
  const meta = files.get(targetAbs);
  const out = { value: new Set(), type: new Set() };
  if (!meta) return out;
  for (const rel of sideEffectConsumers.get(targetAbs) ?? []) {
    out.value.add(rel);
  }
  for (const name of exportNamesOf(meta)) {
    for (const [c, kind] of usedBy.get(KEY(targetAbs, name)) ?? []) {
      (kind === 'type' ? out.type : out.value).add(c);
    }
  }
  return out;
}

// Production (non-test) value consumers of a module, across all exports.
function prodValueConsumersOf(targetAbs) {
  const meta = files.get(targetAbs);
  const out = new Set();
  if (!meta) return out;
  for (const rel of sideEffectConsumers.get(targetAbs) ?? []) {
    if (!isTestPath(rel)) out.add(rel);
  }
  for (const name of exportNamesOf(meta)) {
    for (const [c, kind] of usedBy.get(KEY(targetAbs, name)) ?? []) {
      if (kind === 'value' && !isTestPath(c)) out.add(c);
    }
  }
  return out;
}

const UI_UNIT_JSX = /\.[jt]sx$/;
const UI_COMPONENT_NAME = /^[A-Z]/;
const UI_HOOK_NAME = /^use[A-Z]/;

// Single-use React-style UI units are structure, not sprawl: a component
// used by exactly one parent or a hook used by exactly one component is
// the normal vertical-slice shape. Non-UI exports get no such pass.
function isUiUnit(rel, name) {
  if (UI_HOOK_NAME.test(name)) return true;
  return UI_UNIT_JSX.test(rel) && UI_COMPONENT_NAME.test(name);
}

// ---------- evaluation ----------

const normPrefix = (p) => p.replace(/\/+$/, '');
const SYMBOL_EXEMPT_PREFIXES = SYMBOL_EXEMPT.map(normPrefix);
const SYMBOL_SCOPE_PREFIXES = SYMBOL_SCOPE.map(normPrefix);

function underPrefix(rel, prefix) {
  return rel === prefix || rel.startsWith(`${prefix}/`);
}

function inSymbolScope(rel) {
  if (!inSourceScope(rel) || isTestPath(rel)) return false;
  if (SYMBOL_EXEMPT_PREFIXES.some((p) => underPrefix(rel, p))) {
    return false;
  }
  if (SYMBOL_SCOPE_PREFIXES.length === 0) return true;
  return SYMBOL_SCOPE_PREFIXES.some((p) => underPrefix(rel, p));
}

const violations = [];
const symbolViolations = [];
for (const [file, meta] of files) {
  if (ALLOW.has(meta.rel)) continue;

  const cons = consumerFilesOf(file);
  const kinds = meta.info.exportKinds;
  const hasValueSurface =
    [...kinds.values()].includes('value') || exportNamesOf(meta).size === 0;
  const pool = hasValueSurface ? cons.value : cons.type;
  if (isTarget(meta.rel) && pool.size < MIN_CONSUMERS) {
    violations.push({ rel: meta.rel, count: pool.size });
  }

  if (!inSymbolScope(meta.rel)) continue;
  const moduleConsumers = prodValueConsumersOf(file);
  const edgeNames = new Set(meta.info.exportEdges.map((e) => e.exported));
  const localEdges = localImportEdges(file);
  for (const [name, kind] of kinds) {
    if (kind !== 'value' || edgeNames.has(name)) continue;
    if (isUiUnit(meta.rel, name)) continue;
    const local = meta.info.exports.get(name);
    if (typeof local === 'string' && localEdges.has(local)) continue;
    const entries = usedBy.get(KEY(file, name));
    if (!entries) continue;
    const prod = new Set();
    for (const [rel, k] of entries) {
      if (k === 'value' && !isTestPath(rel)) prod.add(rel);
    }
    if (prod.size === 1 && moduleConsumers.size === 1) {
      symbolViolations.push({
        rel: meta.rel,
        name,
        consumer: [...prod][0],
      });
    }
  }
}

const total = violations.length + symbolViolations.length;
const symbolFails = symbolViolations.length > 0 && !SYMBOL_REPORT_ONLY;
if (total > 0) {
  const verb = REPORT_ONLY ? 'report-only' : 'FAIL';
  if (violations.length > 0) {
    log.error(
      `\n${violations.length} helper file(s) with fewer than ` +
        `${MIN_CONSUMERS} consumer files (${verb}):`,
    );
    for (const v of violations) {
      const hint =
        v.count === 0
          ? 'no consumers - dead on arrival'
          : `only ${v.count} consumer file(s)`;
      log.error(`  ${v.rel} (${hint})`);
    }
  }
  if (symbolViolations.length > 0) {
    const sVerb = symbolFails ? 'FAIL' : 'report-only';
    log.error(
      `\n${symbolViolations.length} exported symbol(s) in modules with ` +
        `a single production consumer (${sVerb}):`,
    );
    for (const v of symbolViolations) {
      log.error(`  ${v.rel}::${v.name} (consumer: ${v.consumer})`);
    }
  }
  log.error(
    'Inline the helper into its caller, move it somewhere it earns its ' +
      'keep, or add a reviewed `singleUseFiles.allow`/`symbolExempt` entry.',
  );
  if (!REPORT_ONLY && (violations.length > 0 || symbolFails)) {
    process.exit(1);
  }
}

log.info(
  `Single-use check OK (${files.size} files scanned, ` +
    `${violations.length} file + ${symbolViolations.length} symbol violation(s)).`,
);
