import { readFileSync } from 'node:fs';
import { chunkFiles } from './scripts/chunk-files.mjs';

// Canonical lint-staged config (dev-standards). Two ignore sources:
//   1. Every file managed by the sync engine (.standards-sync.json lockfile
//      + agentsMd.file) - vendored content is canonical upstream bytes; the
//      drift gate polices it, so fast tools must never rewrite it.
//   2. standards.config.json -> lintStaged.ignore: consumer-declared path
//      substrings their fast tools cannot handle (e.g. generated artifacts).
const IGNORED = (() => {
  const ignored = [];
  try {
    const config = JSON.parse(readFileSync('standards.config.json', 'utf8'));
    if (Array.isArray(config?.lintStaged?.ignore)) {
      ignored.push(
        ...config.lintStaged.ignore.filter((p) => typeof p === 'string'),
      );
    }
    if (typeof config?.agentsMd?.file === 'string') {
      ignored.push(config.agentsMd.file);
    }
  } catch {
    // standards.config.json absent or invalid - lockfile may still apply.
  }
  try {
    const lockfile = JSON.parse(readFileSync('.standards-sync.json', 'utf8'));
    if (lockfile?.files && typeof lockfile.files === 'object') {
      ignored.push(...Object.keys(lockfile.files));
    }
  } catch {
    // .standards-sync.json absent - sync has not been applied yet.
  }
  return ignored;
})();

const codeFiles = ['*.{js,jsx,ts,tsx,mjs,cjs}'];
const styleFiles = ['*.css'];
const docFiles = ['*.{json,jsonc,html,md,mdx,yml,yaml}'];

const lintable = (files) =>
  files.filter((file) => !IGNORED.some((p) => file.includes(p)));

export default {
  [codeFiles[0]]: (files) => {
    const targets = lintable(files);
    if (targets.length === 0) return [];
    return [
      ...chunkFiles(targets).map(
        (chunk) =>
          `oxlint --fix --deny-warnings -D correctness -D suspicious ${chunk.join(' ')}`,
      ),
      // Typed ESLint (strictTypeChecked) is too slow for pre-commit - it
      // stays in the repo's typed-lint gate / CI. Pre-commit keeps only
      // fast tools (hooks-autofix, CI-enforces model).
      ...chunkFiles(targets).map(
        (chunk) => `biome check --write ${chunk.join(' ')}`,
      ),
      ...chunkFiles(targets).map(
        (chunk) => `prettier --write ${chunk.join(' ')}`,
      ),
      ...chunkFiles(targets).map((chunk) => `secretlint ${chunk.join(' ')}`),
    ];
  },
  [styleFiles[0]]: (files) => {
    const targets = lintable(files);
    if (targets.length === 0) return [];
    return [
      ...chunkFiles(targets).map(
        (chunk) => `biome check --write ${chunk.join(' ')}`,
      ),
      ...chunkFiles(targets).map(
        (chunk) => `prettier --write ${chunk.join(' ')}`,
      ),
    ];
  },
  [docFiles[0]]: (files) => {
    const targets = lintable(files);
    if (targets.length === 0) return [];
    return [
      ...chunkFiles(targets).map(
        (chunk) => `prettier --write ${chunk.join(' ')}`,
      ),
      ...chunkFiles(targets).map((chunk) => `secretlint ${chunk.join(' ')}`),
    ];
  },
  '*.env*': (files) => {
    const targets = lintable(files);
    if (targets.length === 0) return [];
    return chunkFiles(targets).map((chunk) => `secretlint ${chunk.join(' ')}`);
  },
};
