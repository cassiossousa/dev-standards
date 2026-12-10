// Coverage-target classification shared by check-diff-coverage.mjs and the
// confirm-allowlist gateConfig proofs: which repo-relative files count as
// measurable source that a coverage gate can demand data for.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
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

// Dev-tool script basenames exempt from coverage demands; consumers list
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
// gateConfig proofs use this to prove a consumer exemption does not hide
// measurable targets: the question is "would this file count without the
// exemption?".
const CORE_EXEMPT_SEGMENTS = new Set(DEFAULT_EXEMPT_SEGMENTS);
function isExemptPathCore(rel) {
  return isExemptPathWith(rel, CORE_EXEMPT_SEGMENTS, false);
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
// upstream bytes: consumers cannot edit them, so demanding consumer-side
// coverage for them is unprovable (upstream ships its own specs).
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
