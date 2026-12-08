import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { resolveRootArg } from './repo-root.mjs';

// Loads `gateConfig` from the consumer's standards.config.json. Gates call
// this instead of hardcoding repo layout; fixtures without a config get {}
// so every gate falls back to its built-in defaults. Result is cached per
// process - specs that need different configs spawn gate processes.
let cached;

export function gateConfig() {
  if (cached !== undefined) return cached;
  try {
    const file = path.join(resolveRootArg(), 'standards.config.json');
    if (!existsSync(file)) {
      cached = {};
      return cached;
    }
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    cached =
      parsed.gateConfig && typeof parsed.gateConfig === 'object'
        ? parsed.gateConfig
        : {};
  } catch {
    cached = {};
  }
  return cached;
}
