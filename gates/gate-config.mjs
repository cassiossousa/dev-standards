import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { resolveRootArg } from './repo-root.mjs';

// Loads `gateConfig` from the consumer's standards.config.json. Gates call
// this instead of hardcoding repo layout; fixtures without a config get {}
// so every gate falls back to its built-in defaults. Result is cached per
// root - specs that need different configs spawn gate processes.
const cache = new Map();

export function gateConfig(root) {
  const resolved = root ?? resolveRootArg();
  if (cache.has(resolved)) return cache.get(resolved);
  let cfg = {};
  try {
    const file = path.join(resolved, 'standards.config.json');
    if (existsSync(file)) {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      if (parsed.gateConfig && typeof parsed.gateConfig === 'object') {
        cfg = parsed.gateConfig;
      }
    }
  } catch {
    cfg = {};
  }
  cache.set(resolved, cfg);
  return cfg;
}
