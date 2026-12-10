// Target classification + test-mapping helpers for check-new-code-tests.mjs.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { gateConfig } from '../gate-config.mjs';
import { isPureReexportBarrel, isPureTypeModule } from './ts-ast-helpers.mjs';

export { isPureReexportBarrel, isPureTypeModule };

const SRC_EXT = /\.(?:ts|tsx)$/;
const SCRIPT_EXT = /\.(?:[cm]?js|ts)$/;
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const BARREL_NAME = /^index\.tsx?$/;
const APP_SRC = /^apps\/[^/]+\/src\//;
const PACKAGE = /^packages\/[^/]+\//;
const ROOT_SCRIPTS = /^scripts\//;
const ROOT_ORCHESTRATORS = /^orchestrators\//;

// Path segments marking non-source surfaces (data, generated, e2e, docs).
// Consumers extend via gateConfig.newCodeTests.exemptSegments.
const DEFAULT_EXEMPT_SEGMENTS = [
  'node_modules',
  'dist',
  'coverage',
  '.output',
  '.vercel',
  '.stryker-tmp',
  'playwright-report',
  'test-results',
  'generated',
  'e2e',
  'docs',
];

function exemptSegments() {
  const extra = gateConfig().newCodeTests?.exemptSegments;
  return new Set([
    ...DEFAULT_EXEMPT_SEGMENTS,
    ...(Array.isArray(extra) ? extra : []),
  ]);
}

// Dev-tool script basenames exempt from the test requirement; consumers list
// theirs via gateConfig.newCodeTests.infrastructureScripts.
function isInfrastructureScript(rel) {
  const configured = gateConfig().newCodeTests?.infrastructureScripts;
  return Array.isArray(configured) && configured.includes(posixBasename(rel));
}

const LOCKFILES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'uv.lock',
]);

const EXEMPT_EXT = /\.(?:json|md|css|html|snap)$/;

function posixBasename(rel) {
  return rel.slice(rel.lastIndexOf('/') + 1);
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasExemptSegment(segments, exempt) {
  return segments.some((seg) => exempt.has(seg));
}

function hasGeneratedApi(rel) {
  return rel.includes('services/api/generated/');
}

function exemptByBase(base) {
  const isConfig = base.includes('.config.');
  const isLockfile = LOCKFILES.has(base);
  const isLogger = base === 'logger.mjs' || base === 'logger.js';
  return EXEMPT_EXT.test(base) || isConfig || isLockfile || isLogger;
}

function exemptByStructure(rel, segments, exempt, infrastructure) {
  return (
    hasExemptSegment(segments, exempt) ||
    hasGeneratedApi(rel) ||
    (infrastructure && isInfrastructureScript(rel))
  );
}

function isExemptPathWith(rel, exempt, infrastructure) {
  const segments = rel.split('/');
  const base = posixBasename(rel);
  if (exemptByBase(base)) return true;
  return exemptByStructure(rel, segments, exempt, infrastructure);
}

export function isExemptPath(rel) {
  return isExemptPathWith(rel, exemptSegments(), true);
}

// Exemption check using ONLY the built-in defaults - consumer-declared
// exemptSegments/infrastructureScripts are ignored. confirm-allowlist's
// gateConfig proofs use this to prove a consumer exemption does not hide real targets: the
// question is "would this file need a test without the exemption?".
const CORE_EXEMPT_SEGMENTS = new Set(DEFAULT_EXEMPT_SEGMENTS);
function isExemptPathCore(rel) {
  return isExemptPathWith(rel, CORE_EXEMPT_SEGMENTS, false);
}

// A changed file that counts as "a test landed in this change" for the
// no-test tripwire: spec/test naming outside exempt surfaces (e2e/,
// generated/, docs/, ...).
export function isTestFilePath(rel) {
  return TEST_FILE.test(posixBasename(rel)) && !isExemptPath(rel);
}
// TypeScript ScriptKind for a file based on its extension.
export function scriptKindFor(rel) {
  const ext = rel.slice(rel.lastIndexOf('.'));
  const kindMap = {
    '.ts': ts.ScriptKind.TS,
    '.tsx': ts.ScriptKind.TSX,
    '.js': ts.ScriptKind.JS,
    '.jsx': ts.ScriptKind.JSX,
    '.mjs': ts.ScriptKind.JS,
    '.cjs': ts.ScriptKind.JS,
  };
  return kindMap[ext] ?? ts.ScriptKind.Unknown;
}

function isNonSourceName(base) {
  return base.endsWith('.d.ts') || TEST_FILE.test(base);
}

function isScriptTarget(rel, base) {
  return (
    (ROOT_SCRIPTS.test(rel) || ROOT_ORCHESTRATORS.test(rel)) &&
    SCRIPT_EXT.test(base)
  );
}

function isAppSourceTarget(rel, base) {
  return APP_SRC.test(rel) && SRC_EXT.test(base);
}

function isPackageSourceFile(rel, base, root) {
  if (!PACKAGE.test(rel) || !SRC_EXT.test(base)) return false;
  if (!BARREL_NAME.test(base)) return true;
  return !isPureReexportBarrel(path.join(root, rel));
}

// .ts/.tsx files that exist on disk and are not pure type modules.
function isRuntimeSourceTarget(rel, base, root) {
  if (!SRC_EXT.test(base)) return false;
  const abs = path.join(root, rel);
  return !(existsSync(abs) && isPureTypeModule(abs));
}

// Files listed in the consumer's .standards-sync.json lockfile are vendored
// upstream bytes: consumers cannot edit them, so demanding a consumer-authored
// covering spec is unprovable (upstream ships its own specs, which the
// assertion checker cannot always recognize through spec-helpers).
const vendoredCache = new Map();
function vendoredFiles(root) {
  if (!vendoredCache.has(root)) {
    let files = new Set();
    try {
      const lock = JSON.parse(
        readFileSync(path.join(root, '.standards-sync.json'), 'utf8'),
      );
      if (lock?.files && typeof lock.files === 'object') {
        files = new Set(Object.keys(lock.files));
      }
    } catch {
      files = new Set();
    }
    vendoredCache.set(root, files);
  }
  return vendoredCache.get(root);
}

function isTargetFileWith(rel, root, exemptCheck) {
  if (exemptCheck(rel)) return false;
  if (vendoredFiles(root).has(rel)) return false;
  const base = posixBasename(rel);
  if (isNonSourceName(base)) return false;
  if (isScriptTarget(rel, base)) return true;
  if (!isRuntimeSourceTarget(rel, base, root)) return false;
  if (isAppSourceTarget(rel, base)) return true;
  return isPackageSourceFile(rel, base, root);
}

export function isTargetFile(rel, root) {
  return isTargetFileWith(rel, root, isExemptPath);
}

// isTargetFile ignoring consumer-declared exemptions (vendored lockfile
// files stay excluded - they are never consumer targets) - the proof
// primitive for the gateConfig exemptSegments proof.
export function isTargetFileCore(rel, root) {
  return isTargetFileWith(rel, root, isExemptPathCore);
}

// The tree a target's tests must live under: apps scope to src/, packages
// scope to the package root (they have no src/ dir).
const PATH_SEPARATOR = '/';
const SCRIPTS_PREFIX = 'scripts/';
const ORCHESTRATORS_PREFIX = 'orchestrators/';

export function workspaceSourceRoot(target) {
  if (target.startsWith(SCRIPTS_PREFIX)) return SCRIPTS_PREFIX;
  if (target.startsWith(ORCHESTRATORS_PREFIX)) return ORCHESTRATORS_PREFIX;
  const segments = target.split(PATH_SEPARATOR);
  if (segments[0] === 'apps')
    return `${segments.slice(0, 3).join(PATH_SEPARATOR)}${PATH_SEPARATOR}`;
  return `${segments.slice(0, 2).join(PATH_SEPARATOR)}${PATH_SEPARATOR}`;
}

function stemOf(rel) {
  return posixBasename(rel).replace(/\.(?:ts|tsx|[cm]?js)$/, '');
}

// Concrete + pattern expectations shown in FAIL output.
function scriptSpecDirectory(target) {
  const directory = path.posix.dirname(target);
  return directory === '.' ? '' : `${directory}/`;
}

function isScriptSurface(target) {
  return target.startsWith('scripts/') || target.startsWith('orchestrators/');
}

export function expectedTestsFor(target) {
  if (isScriptSurface(target)) {
    const name = stemOf(target);
    const directory = scriptSpecDirectory(target);
    return [
      `${directory}${name}.spec.mjs`,
      `or any ${directory}*.spec.mjs containing "${name}"`,
    ];
  }
  const root = workspaceSourceRoot(target);
  const stem = escapeRegExp(stemOf(target));
  return [
    `a sibling ${stemOf(target)}.test.ts(x)/.spec.ts(x)`,
    `or any ${root}** file named ${stem}.{test,spec}.{ts,tsx}`,
  ];
}

// Changed files that map to `target` as its covering test(s).
export function coveringTests(target, changedSet) {
  if (isScriptSurface(target)) {
    const name = stemOf(target);
    const directory = scriptSpecDirectory(target);
    const primary = `${directory}${name}.spec.mjs`;
    return [...changedSet]
      .filter((file) => {
        if (file === primary) return true;
        return (
          file.startsWith(directory) &&
          file.split('/').length ===
            directory.split('/').filter(Boolean).length + 1 &&
          file.endsWith('.spec.mjs') &&
          posixBasename(file).includes(name)
        );
      })
      .toSorted();
  }
  const root = workspaceSourceRoot(target);
  const stem = stemOf(target);
  const testName = new RegExp(
    `^${escapeRegExp(stem)}\\.(?:test|spec)\\.(?:ts|tsx)$`,
  );
  return [...changedSet]
    .filter(
      (file) => file.startsWith(root) && testName.test(posixBasename(file)),
    )
    .toSorted();
}
