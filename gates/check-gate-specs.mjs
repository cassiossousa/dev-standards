import { existsSync } from 'node:fs';
import path from 'node:path';
import { gateConfig } from './gate-config.mjs';
import { createLogger } from './logger.mjs';
import { resolveRootArg } from './repo-root.mjs';
import { invokedAsScript } from './script-cli.mjs';
import { walk } from './walk.mjs';

const log = createLogger('check-gate-specs');

// Gate: every check-*/audit-* script under the gates directory must carry
// a co-located <name>.spec.mjs with falsification coverage. This is the
// mechanical half of the "NO Unverified Gates" rule - a gate that cannot
// prove it catches the defect it exists for is test theater.
//
// Scan root: consumers vendor this file into scripts/, dev-standards
// dogfoods it from gates/ - resolve whichever exists under --root.
// App-coupled scripts outside the scan root (apps/*/scripts) are out of
// scope by design; repos needing coverage there extend the scan via
// gateConfig.gateSpecs.scanDirs.
//
// Exemptions: gateConfig.gateSpecs.exempt lists basenames or
// repo-relative paths of scripts that legitimately cannot carry a spec.

const GATE_NAME = /^(?:check|audit)-[^/\\]+\.mjs$/;
const isSpecFile = (name) => name.endsWith('.spec.mjs');

function scanRoots(root, gateSpecConfig) {
  const configured = Array.isArray(gateSpecConfig.scanDirs)
    ? gateSpecConfig.scanDirs.filter((d) => typeof d === 'string')
    : null;
  if (configured) return configured.map((d) => path.join(root, d));
  for (const candidate of ['scripts', 'gates']) {
    const dir = path.join(root, candidate);
    if (existsSync(dir)) return [dir];
  }
  return [];
}

function isExempt(rel, base, exempt) {
  return exempt.includes(rel) || exempt.includes(base);
}

export function missingGateSpecs(rootDir) {
  const root = rootDir ?? resolveRootArg();
  const gateSpecConfig = gateConfig(root).gateSpecs ?? {};
  const exempt = Array.isArray(gateSpecConfig.exempt)
    ? gateSpecConfig.exempt
    : [];
  const missing = [];
  for (const dir of scanRoots(root, gateSpecConfig)) {
    for (const file of walk(dir)) {
      const name = path.basename(file);
      if (!GATE_NAME.test(name) || isSpecFile(name)) continue;
      const rel = path.relative(root, file).split(path.sep).join('/');
      if (isExempt(rel, name, exempt)) continue;
      if (!existsSync(file.replace(/\.mjs$/, '.spec.mjs'))) {
        missing.push(rel);
      }
    }
  }
  return missing.toSorted();
}

if (invokedAsScript(import.meta.url)) {
  const missing = missingGateSpecs(resolveRootArg());
  if (missing.length > 0) {
    log.error(
      'Gate scripts without a co-located falsification spec:\n' +
        missing.map((f) => `  ${f}`).join('\n') +
        '\n\nEvery check-*/audit-* script must carry <name>.spec.mjs ' +
        'with pass + falsification cases (see AGENTS.md "NO Unverified Gates").',
    );
    process.exit(1);
  }
  log.info('All gate scripts carry falsification specs.');
}
