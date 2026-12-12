// The single deterministic gate for standards.config.json `gateConfig`
// exemption categories. Every exemption-bearing key is proven
// mechanically by proveGateConfigExemptions (gate-exemptions.mjs) - a
// `reason` string is documentation for humans, never proof.
//
// Stale exemptions (matching nothing on disk) fail - delete them.
import { proveGateConfigExemptions } from './gate-exemptions.mjs';
import { createLogger } from './logger.mjs';
import { resolveRootArg } from './repo-root.mjs';

const log = createLogger('confirm-allowlist');
const ROOT = resolveRootArg();

const violations = proveGateConfigExemptions(ROOT);
if (violations.length > 0) {
  log.error('Exemptions failed their deterministic proof:');
  for (const v of violations) log.error(`  ${v}`);
  process.exit(1);
}
log.info('confirm-allowlist: gateConfig exemptions proven');
