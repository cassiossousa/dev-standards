import { readFileSync } from 'node:fs';
import { chunkFiles } from './scripts/chunk-files.mjs';

// Canonical lint-staged config (dev-standards). Consumers may declare
// path substrings their fast tools cannot handle via
// standards.config.json -> lintStaged.ignore (e.g. generated contract
// artifacts); those files are filtered out before lint-staged runs.
const IGNORED = (() => {
  try {
    const config = JSON.parse(readFileSync('standards.config.json', 'utf8'));
    return Array.isArray(config?.lintStaged?.ignore)
      ? config.lintStaged.ignore.filter((p) => typeof p === 'string')
      : [];
  } catch {
    return [];
  }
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
  [styleFiles[0]]: (files) => [
    ...chunkFiles(files).map(
      (chunk) => `biome check --write ${chunk.join(' ')}`,
    ),
    ...chunkFiles(files).map((chunk) => `prettier --write ${chunk.join(' ')}`),
  ],
  [docFiles[0]]: (files) => [
    ...chunkFiles(files).map((chunk) => `prettier --write ${chunk.join(' ')}`),
    ...chunkFiles(files).map((chunk) => `secretlint ${chunk.join(' ')}`),
  ],
  '*.env*': (files) =>
    chunkFiles(files).map((chunk) => `secretlint ${chunk.join(' ')}`),
};
