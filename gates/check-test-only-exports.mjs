import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { ROOT, scanEntries } from './check-gate-lib.mjs';
import { gateConfig } from './gate-config.mjs';
import { createLogger } from './logger.mjs';

const log = createLogger('check-test-only-exports');

// Gate: a production export must have at least one production importer.
// Single-file lint rules cannot see the import graph, so agents kept
// "fixing" test-only exports by rewording JSDoc comments while the symbol
// stayed test-facing. This gate parses every scanned TS file, resolves
// import/export specifiers (relative paths, tsconfig `paths` aliases,
// workspace package exports), and fails when an export under a workspace
// `src/` tree is reachable only from test-scope files (specs, e2e,
// testkit, fixtures).
//
// Test-scope is a path classification, not a naming convention agents can
// comment around: *.spec.*/*.test.*/*.stories.*, plus any path segment in
// the test-segment set (e2e, test, testkit, __tests__, __mocks__,
// fixtures, testdata, ...).
//
// Consumer overrides via standards.config.json -> gateConfig:
//   testOnlyExports.scope        workspace groups scanned for exports
//                                (default ['apps', 'packages'])
//   testOnlyExports.testSegments extra test-scope path segments
//   testOnlyExports.allow        'rel/path.ts::ExportName' exemptions for
//                                reviewed contract exports (storage keys,
//                                route lists specs must import)
//   testOnlyExports.reportOnly   print violations, exit 0 (adoption ramp)
//
// Marker discipline (big-tech convention, see plan appendix): two
// distinct markers, not synonyms -
//   `_testOnly*` name or `@testOnly` JSDoc: declared TEST-facing symbol.
//     Specs may import it; a production import is itself a violation
//     (the marker must stay accurate, like @ts-expect-error).
//   `@internal` JSDoc: package-internal API (TSDoc semantics). Production
//     and test imports are both fine; when ONLY tests consume it the gate
//     warns - it may be a genuine internal contract or a leak.
// Type-only exports also report as warnings - they cost nothing at
// runtime and knip owns dead-type detection.

const cfg = gateConfig().testOnlyExports ?? {};
const SCOPE_GROUPS = Array.isArray(cfg.scope)
  ? cfg.scope
  : ['apps', 'packages'];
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
  ...(Array.isArray(cfg.testSegments) ? cfg.testSegments : []),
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
const REPORT_ONLY = cfg.reportOnly === true;
const EXPORTS_UNDER = process.argv
  .find((a) => a.startsWith('--exports-under='))
  ?.slice('--exports-under='.length);
const ALLOW = new Set(
  Array.isArray(cfg.allow)
    ? cfg.allow.filter((e) => typeof e === 'string')
    : [],
);

const TEST_FILE = /\.(?:spec|test|stories)\.[cm]?[jt]sx?$/;
// `*Fixture.ts(x)` is the repo convention for spec harness modules that
// live next to the code they exercise - they are test-scope by name.
const FIXTURE_FILE = /Fixture\.[cm]?[jt]sx?$/;

function isTestPath(rel) {
  if (TEST_FILE.test(rel) || FIXTURE_FILE.test(rel)) return true;
  return rel.split('/').some((seg) => TEST_SEGMENTS.has(seg));
}

function inExportScope(rel) {
  if (!/\.(?:ts|tsx)$/.test(rel) || rel.endsWith('.d.ts')) return false;
  const m = rel.match(/^(apps|packages)\/[^/]+\/src\//);
  return m !== null && SCOPE_GROUPS.includes(m[1]);
}

// ---------- module resolution ----------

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

// Workspace package map: '@career-hub/ui' -> { dir, exports } built from
// every apps/*/package.json + packages/*/package.json. Fallback for
// specifiers ts.resolveModuleName cannot map (exports targets are raw
// .ts source, which bundler resolution may decline).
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
    } catch {
      // malformed manifest - skip
    }
  }
}

function exportTarget(file) {
  if (typeof file !== 'string') return null;
  if (existsSync(file)) return path.normalize(file);
  for (const ext of ['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts']) {
    if (existsSync(file + ext)) return path.normalize(file + ext);
  }
  for (const ext of ['.ts', '.tsx', '.js', '.jsx']) {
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

function hasModifier(node, kind) {
  return (
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node) ?? []).some((m) => m.kind === kind)
  );
}

// `@testOnly` / `@internal` JSDoc declares export visibility intent.
// Returns 'testOnly' | 'internal' | null; testOnly wins when both appear.
function visibilityTag(node) {
  let found = null;
  for (const c of ts.getJSDocCommentsAndTags(node)) {
    if (!ts.isJSDoc(c) || !c.tags) continue;
    for (const tag of c.tags) {
      const t = tag.tagName?.text?.toLowerCase();
      if (t === 'testonly') return 'testOnly';
      if (t === 'internal') found = 'internal';
    }
  }
  return found;
}

// Returns { imports, exportEdges, starSpecs, exports, markers, typeOnly }.
// exports maps exportedName -> localName (string) or null when the export
// does not alias a local binding (declarations, `export =`).
// markers maps exportedName -> 'testOnly' | 'internal'; typeOnly =
// compile-time-only export (interface, type alias, `export type`).
function analyzeFile(file, rel) {
  const text = readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(
    rel,
    text,
    ts.ScriptTarget.Latest,
    true,
    rel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const imports = [];
  const exportEdges = [];
  const starSpecs = [];
  const exports = new Map();
  const markers = new Map();
  const typeOnly = new Set();

  const addExport = (exported, local, kind = 'value') => {
    if (!exports.has(exported)) exports.set(exported, local);
    if (kind === 'type') typeOnly.add(exported);
  };

  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
      const clause = st.importClause;
      const spec = st.moduleSpecifier.text;
      if (!clause) {
        imports.push({ spec, bindings: [], namespace: false });
        continue;
      }
      const bindings = [];
      if (clause.name) {
        bindings.push({ exported: 'default', local: clause.name.text });
      }
      const nb = clause.namedBindings;
      let namespace = false;
      if (nb) {
        if (ts.isNamespaceImport(nb)) {
          namespace = true;
        } else {
          for (const el of nb.elements) {
            bindings.push({
              exported: el.propertyName?.text ?? el.name.text,
              local: el.name.text,
            });
          }
        }
      }
      imports.push({ spec, bindings, namespace });
      continue;
    }

    const stmtMarker = visibilityTag(st);
    const note = (exported, kind = 'value') => {
      const m = exported.startsWith('_testOnly') ? 'testOnly' : stmtMarker;
      if (m) markers.set(exported, m);
      if (kind === 'type') typeOnly.add(exported);
    };

    if (ts.isExportDeclaration(st)) {
      const spec =
        st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)
          ? st.moduleSpecifier.text
          : null;
      const clause = st.exportClause;
      if (spec !== null) {
        if (clause && ts.isNamedExports(clause)) {
          for (const el of clause.elements) {
            const exported = el.name.text;
            note(exported, st.isTypeOnly || el.isTypeOnly ? 'type' : 'value');
            exportEdges.push({
              exported,
              spec,
              imported: el.propertyName?.text ?? el.name.text,
            });
          }
        } else if (clause && ts.isNamespaceExport(clause)) {
          // `export * as ns from 'm'`
          note(clause.name.text);
          exportEdges.push({ exported: clause.name.text, spec, imported: '*' });
        } else if (!clause) {
          starSpecs.push(spec);
        }
      } else if (clause && ts.isNamedExports(clause)) {
        for (const el of clause.elements) {
          const exported = el.name.text;
          note(exported, st.isTypeOnly || el.isTypeOnly ? 'type' : 'value');
          addExport(exported, el.propertyName?.text ?? el.name.text);
        }
      }
      continue;
    }

    if (ts.isExportAssignment(st)) {
      note('default');
      addExport('default', null);
      continue;
    }

    if (!hasModifier(st, ts.SyntaxKind.ExportKeyword)) continue;
    if (hasModifier(st, ts.SyntaxKind.DeclareKeyword)) continue;

    const isTypeDecl =
      ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st);
    const kind = isTypeDecl ? 'type' : 'value';

    if (ts.isVariableStatement(st)) {
      for (const decl of st.declarationList.declarations) {
        for (const name of bindingNames(decl.name)) {
          note(name);
          addExport(name, name, kind);
        }
      }
      continue;
    }
    const isDefault = hasModifier(st, ts.SyntaxKind.DefaultKeyword);
    const nameNode = st.name;
    if (nameNode && ts.isIdentifier(nameNode)) {
      const exported = isDefault ? 'default' : nameNode.text;
      note(exported);
      addExport(exported, nameNode.text, kind);
    } else if (isDefault) {
      note('default');
      addExport('default', null);
    }
  }

  // Dynamic `import('./x')` cannot be statically bound - treat it as a
  // namespace import of the target so lazy routes and code splitting do
  // not false-positive every export of the target module.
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
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  return { imports, exportEdges, starSpecs, exports, markers, typeOnly };
}

// ---------- graph ----------

const files = new Map(); // abs path -> { rel, file, isTest, info }

for (const { rel, file } of scanEntries(ROOT, (r) => {
  if (!/\.(?:ts|tsx)$/.test(r) || r.endsWith('.d.ts')) return true;
  return r.split('/').some((seg) => SKIP_SEGMENTS.has(seg));
})) {
  const abs = path.normalize(file);
  files.set(abs, {
    rel,
    file: abs,
    isTest: isTestPath(rel),
    info: analyzeFile(abs, rel),
  });
}

// Resolved imports per file: only targets that are themselves scanned.
const resolvedImports = new Map(); // abs importer -> [{target, bindings, namespace}]
for (const [file, meta] of files) {
  const list = [];
  for (const imp of meta.info.imports) {
    const target = resolveSpecifier(imp.spec, file);
    if (target !== null && files.has(target)) {
      list.push({ target, bindings: imp.bindings, namespace: imp.namespace });
    }
  }
  resolvedImports.set(file, list);
}

// localName -> { target, exported } for `import {a as b}` bindings; lets
// `export { b }` (no module specifier) propagate usage back to the source.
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

// Re-export edges resolved to scanned targets.
// exportEdges entries gain `target`; starSpecs become [{target}].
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
  for (const spec of meta.info.starSpecs) {
    const target = resolveSpecifier(spec, file);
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

// Seeds + worklist propagation of "used" marks through re-export edges.
function computeUsed(seedIsTest) {
  const used = new Set();
  const queue = [];
  const push = (file, name) => {
    const k = KEY(file, name);
    if (!used.has(k)) {
      used.add(k);
      queue.push(k);
    }
  };
  const markAll = (file, seen = new Set()) => {
    if (seen.has(file)) return;
    seen.add(file);
    const meta = files.get(file);
    if (!meta) return;
    for (const name of exportNamesOf(meta)) push(file, name);
    const { named, stars } = resolvedEdges(file);
    for (const t of stars) markAll(t, seen);
    for (const e of named) {
      if (e.imported === '*') markAll(e.target, seen);
    }
  };

  for (const [file, meta] of files) {
    if (meta.isTest !== seedIsTest) continue;
    for (const imp of resolvedImports.get(file) ?? []) {
      const tmeta = files.get(imp.target);
      if (!tmeta) continue;
      if (imp.namespace) markAll(imp.target);
      for (const b of imp.bindings) push(imp.target, b.exported);
    }
  }

  while (queue.length > 0) {
    const k = queue.pop();
    const sep = k.lastIndexOf('::');
    const file = k.slice(0, sep);
    const name = k.slice(sep + 2);
    const meta = files.get(file);
    if (!meta) continue;

    const { named, stars } = resolvedEdges(file);
    for (const e of named) {
      if (e.exported !== name) continue;
      if (e.imported === '*') markAll(e.target);
      else push(e.target, e.imported);
    }
    for (const t of stars) push(t, name);

    // `import {a as b}; export {b}` - exported local name aliases an import.
    const local = meta.info.exports.get(name);
    if (typeof local === 'string') {
      const src = localImportEdges(file).get(local);
      if (src) push(src.target, src.exported);
    }
  }
  return used;
}

const prodUsed = computeUsed(false);

// Test importers per (file,name) for the violation report.
const testImporters = new Map();
for (const [file, meta] of files) {
  if (!meta.isTest) continue;
  for (const imp of resolvedImports.get(file) ?? []) {
    const tmeta = files.get(imp.target);
    if (!tmeta) continue;
    const names = imp.namespace
      ? [...exportNamesOf(tmeta)]
      : imp.bindings.map((b) => b.exported);
    for (const name of names) {
      const k = KEY(imp.target, name);
      if (!testImporters.has(k)) testImporters.set(k, new Set());
      testImporters.get(k).add(meta.rel);
    }
  }
}

const errors = [];
const warnings = [];
const posixDirname = (p) => {
  const i = p.lastIndexOf('/');
  return i === -1 ? '' : p.slice(0, i);
};
for (const meta of files.values()) {
  if (meta.isTest || !inExportScope(meta.rel)) continue;
  if (EXPORTS_UNDER && !meta.rel.startsWith(EXPORTS_UNDER)) continue;
  for (const name of exportNamesOf(meta)) {
    if (ALLOW.has(`${meta.rel}::${name}`)) continue;
    const key = KEY(meta.file, name);
    const marker = meta.info.markers.get(name);
    const testers = [...(testImporters.get(key) ?? [])].slice(0, 3);
    if (prodUsed.has(key)) {
      // @testOnly declared but production-reachable: the marker lied.
      // @internal is package API - production consumers are expected.
      if (marker === 'testOnly') {
        errors.push({ rel: meta.rel, name, testers, lied: true });
      }
      continue;
    }
    if (marker === 'testOnly') continue;
    const colocated =
      testers.length > 0 &&
      testers.every((t) => posixDirname(t) === posixDirname(meta.rel));
    const entry = { rel: meta.rel, name, testers, colocated };
    if (marker === 'internal') {
      warnings.push({ ...entry, why: 'internal consumed only by tests' });
    } else if (meta.info.typeOnly.has(name)) {
      warnings.push({ ...entry, why: 'type-only' });
    } else {
      errors.push(entry);
    }
  }
}

const report = (list, stream) => {
  for (const v of list) {
    const hint =
      v.testers.length > 0 ? ` (test importers: ${v.testers.join(', ')})` : '';
    const tags = [
      v.lied ? 'marked test-only but production-reachable' : null,
      v.colocated ? 'colocated' : null,
      v.why ?? null,
    ]
      .filter(Boolean)
      .join(', ');
    stream(`  ${v.rel}: export '${v.name}'${hint}${tags ? ` [${tags}]` : ''}`);
  }
};

if (errors.length > 0 || warnings.length > 0) {
  const verb = REPORT_ONLY ? 'report-only' : 'FAIL';
  if (errors.length > 0) {
    log.error(
      `\n${errors.length} production export(s) reachable only from test files (${verb}):`,
    );
    report(errors, (m) => log.error(m));
  }
  if (warnings.length > 0) {
    log.warn(`\n${warnings.length} non-blocking finding(s) (warning):`);
    report(warnings, (m) => log.warn(m));
  }
  log.error(
    'Unexport the symbol and drive specs through public entry points, ' +
      'move it to test scope, mark it `_testOnly`/`@testOnly`/`@internal`, ' +
      'or add a reviewed `testOnlyExports.allow` entry.',
  );
  if (errors.length > 0 && !REPORT_ONLY) process.exit(1);
}

log.info(
  `Test-only-exports check OK (${files.size} files scanned, ` +
    `${errors.length} error(s), ${warnings.length} warning(s)).`,
);
