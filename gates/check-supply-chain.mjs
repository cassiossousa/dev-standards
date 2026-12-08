import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createLogger } from './logger.mjs';
import { ROOT } from './repo-root.mjs';

// On-demand supply-chain audit of package-lock.json: every resolved tarball
// must come from the npm registry over HTTPS with an integrity hash, and no
// git/file/http dependencies may appear. Packages with install scripts are
// listed for manual review (reported, not failed - several legit deps use
// them). NOT wired into verify:* - run manually or in a dedicated security
// job. Usage: node scripts/check-supply-chain.mjs [--lockfile <path>]

const log = createLogger('check-supply-chain');
const lockfileArgIndex = process.argv.indexOf('--lockfile');
const LOCKFILE =
  lockfileArgIndex === -1
    ? path.join(ROOT, 'package-lock.json')
    : path.resolve(process.argv[lockfileArgIndex + 1] ?? '.');

const REGISTRY_PREFIX = 'https://registry.npmjs.org/';

function registryViolation(name, entry) {
  if (entry.resolved === undefined) {
    return `${name}: no "resolved" URL (non-registry dependency?)`;
  }
  if (!entry.resolved.startsWith(REGISTRY_PREFIX)) {
    return `${name}: resolved from non-registry URL ${entry.resolved}`;
  }
  const missingIntegrity =
    typeof entry.integrity !== 'string' || entry.integrity === '';
  return missingIntegrity
    ? `${name}: registry tarball missing "integrity" hash`
    : null;
}

function isRegistryEntry(entry) {
  return entry.resolved?.startsWith(REGISTRY_PREFIX) === true;
}

// Returns null for entries that carry no tarball to audit (root project,
// workspace packages, symlinks). Otherwise { violation, installScript, name }.
function auditEntry(key, entry) {
  if (key === '' || !key.includes('node_modules/') || entry.link === true) {
    return null;
  }
  const name = key.replace(/^.*node_modules\//, '');
  return {
    violation: registryViolation(name, entry),
    installScript: isRegistryEntry(entry) && entry.hasInstallScript === true,
    name,
  };
}

function audit(lockfilePath) {
  const lock = JSON.parse(readFileSync(lockfilePath, 'utf8'));
  const packages = lock.packages ?? {};

  const violations = [];
  const installScripts = [];

  for (const [key, entry] of Object.entries(packages).toSorted(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const result = auditEntry(key, entry);
    if (result === null) continue;
    if (result.violation !== null) violations.push(result.violation);
    if (result.installScript) installScripts.push(result.name);
  }

  return { violations, installScripts };
}

const { violations, installScripts } = audit(LOCKFILE);

for (const name of installScripts) {
  log.info(`install-script: ${name} (review manually)`);
}

if (violations.length > 0) {
  for (const violation of violations) {
    log.error(`Supply-chain check FAILED: ${violation}`);
  }
  log.error(`Supply-chain check failed with ${violations.length} issue(s).`);
  process.exit(1);
}

log.info(
  `Supply-chain check OK: ${installScripts.length} install-script package(s) noted.`,
);
