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
//   reportOnly   print violations, exit 0 (adoption ramp)
//
// Consumers are counted through the TypeScript import graph: direct
// importers plus anyone reaching the file through re-export edges
// (named, `export *`, `export * as ns`, local `export {x}` aliases of
// imports). Namespace and side-effect imports count. Test-scope files
// are valid consumers - a helper used by two specs is still "used";
// whether it belongs in src/ vs testkit is a placement question this
// gate deliberately does not answer. Star re-exports propagate
// conservatively: a consumer of `export * from './a'` is attributed to
// every name `a` exports, which can only over-count, never under-count.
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
    } catch {
      // malformed manifest - skip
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

// Returns { imports, exportEdges, starSpecs, exports }.
// imports: [{ spec, bindings: [{exported, local}], namespace }] - a bare
// `import 'x'` yields empty bindings and namespace=false (side-effect).
// exportEdges: [{ exported, spec, imported }] for `export ... from 'm'`.
// starSpecs: module specifiers of `export * from 'm'`.
// exports: Map exportedName -> localName (string) or null.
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

  const addExport = (exported, local) => {
    if (!exports.has(exported)) exports.set(exported, local);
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

    if (ts.isExportDeclaration(st)) {
      const spec =
        st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)
          ? st.moduleSpecifier.text
          : null;
      const clause = st.exportClause;
      if (spec !== null) {
        if (clause && ts.isNamedExports(clause)) {
          for (const el of clause.elements) {
            exportEdges.push({
              exported: el.name.text,
              spec,
              imported: el.propertyName?.text ?? el.name.text,
            });
          }
        } else if (clause && ts.isNamespaceExport(clause)) {
          exportEdges.push({ exported: clause.name.text, spec, imported: '*' });
        } else if (!clause) {
          starSpecs.push(spec);
        }
      } else if (clause && ts.isNamedExports(clause)) {
        for (const el of clause.elements) {
          addExport(el.name.text, el.propertyName?.text ?? el.name.text);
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
    if (ts.isVariableStatement(st)) {
      for (const decl of st.declarationList.declarations) {
        for (const name of bindingNames(decl.name)) {
          addExport(name, name);
        }
      }
      continue;
    }
    const isDefault = mods.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
    if (nameNode && ts.isIdentifier(nameNode)) {
      addExport(isDefault ? 'default' : nameNode.text, nameNode.text);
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
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  return { imports, exportEdges, starSpecs, exports };
}

// ---------- graph ----------

const files = new Map(); // abs path -> { rel, info }

for (const { rel, file } of scanEntries(ROOT, (r) => {
  if (!SOURCE_EXT.test(r) || DECLARATION_EXT.test(r)) return true;
  return r.split('/').some((seg) => SKIP_SEGMENTS.has(seg));
})) {
  files.set(path.normalize(file), { rel, info: analyzeFile(file, rel) });
}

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

// usedBy: KEY(file, exportedName) -> Set<consumer repo-relative path>.
// Consumers propagate backwards through re-export edges so a helper
// reached via `export {x} from './h'` barrels counts its real users,
// not the barrel.
const usedBy = new Map();
const sideEffectConsumers = new Map(); // abs target -> Set<consumer rel>
const queue = [];

function addConsumers(file, name, rels) {
  const k = KEY(file, name);
  let set = usedBy.get(k);
  if (!set) {
    set = new Set();
    usedBy.set(k, set);
  }
  let grew = false;
  for (const rel of rels) {
    if (!set.has(rel)) {
      set.add(rel);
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
      for (const name of exportNamesOf(tmeta)) {
        addConsumers(imp.target, name, [meta.rel]);
      }
      continue;
    }
    for (const b of imp.bindings) {
      addConsumers(imp.target, b.exported, [meta.rel]);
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
  if (!meta) return new Set();
  const out = new Set(sideEffectConsumers.get(targetAbs) ?? []);
  for (const name of exportNamesOf(meta)) {
    for (const c of usedBy.get(KEY(targetAbs, name)) ?? []) out.add(c);
  }
  return out;
}

// ---------- evaluation ----------

const violations = [];
for (const [file, meta] of files) {
  if (ALLOW.has(meta.rel) || !isTarget(meta.rel)) continue;
  const consumers = consumerFilesOf(file);
  if (consumers.size >= MIN_CONSUMERS) continue;
  violations.push({ rel: meta.rel, count: consumers.size });
}

if (violations.length > 0) {
  const verb = REPORT_ONLY ? 'report-only' : 'FAIL';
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
  log.error(
    'Inline the helper into its caller, move it somewhere it earns its ' +
      'keep, or add a reviewed `singleUseFiles.allow` entry.',
  );
  if (!REPORT_ONLY) process.exit(1);
}

log.info(
  `Single-use check OK (${files.size} files scanned, ` +
    `${violations.length} violation(s)).`,
);
