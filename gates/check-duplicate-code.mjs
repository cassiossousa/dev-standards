import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { gateConfig } from './gate-config.mjs';
import { createLogger } from './logger.mjs';
import { resolveRootArg, workspaceDirs } from './repo-root.mjs';

// Clone gate: jscpd over the consumer's source dirs. jscpd takes explicit
// paths only - no globs - so this script enumerates them; npm-script glob
// expansion is not portable to Windows cmd. Layout comes from
// standards.config.json -> gateConfig.duplicateCode:
//   dirs:        top-level scan dirs (default: career-hub monorepo layout)
//   configFiles: workspace-root config file names added to the scan
//   ignore:      extra jscpd --ignore patterns (generated artifacts etc.)
//   ignorePatterns: extra jscpd --ignore-pattern regexes (code-level)
// Requires jscpd as a consumer devDependency.

const log = createLogger('check-duplicate-code');
const ROOT = resolveRootArg();
const configured = gateConfig().duplicateCode ?? {};

const DEFAULT_SCAN_DIRS = ['src', 'scripts', 'e2e'];
const SCAN_DIRS = Array.isArray(configured.dirs)
  ? configured.dirs.filter((d) => typeof d === 'string')
  : DEFAULT_SCAN_DIRS;

// tsconfig.json excluded: app tsconfigs are thin `extends` wiring whose
// include/exclude/paths tails are identical by convention, and JSON has no
// composition mechanism to dedupe them further (shared strictness already
// lives in tsconfig.base.json).
const DEFAULT_CONFIG_FILE_NAMES = [
  'playwright.config.ts',
  'jest.config.cjs',
  'stryker.config.mjs',
  'stryker.core.config.mjs',
  'vite.config.ts',
  '.dependency-cruiser.cjs',
];
const CONFIG_FILE_NAMES = Array.isArray(configured.configFiles)
  ? configured.configFiles.filter((f) => typeof f === 'string')
  : DEFAULT_CONFIG_FILE_NAMES;

const DEFAULT_IGNORES = [];
const IGNORES = [
  ...DEFAULT_IGNORES,
  ...(Array.isArray(configured.ignore)
    ? configured.ignore.filter((f) => typeof f === 'string')
    : []),
];

// Import statements are boilerplate - every sibling file repeats them and
// jscpd counts tokens, not semantics, so shared import blocks clone-flag
// constantly. Non-star imports and side-effect imports are excluded from
// detection; `import * as ns` stays counted because namespace imports are
// rare enough to be worth reviewing. Rust-regex flavor: no look-around.
const DEFAULT_IGNORE_PATTERNS = [
  String.raw`import\s[^*][^;]*from\s*['"][^'"]*['"]`,
  String.raw`import\s['"][^'"]*['"]`,
];
const IGNORE_PATTERNS = [
  ...DEFAULT_IGNORE_PATTERNS,
  ...(Array.isArray(configured.ignorePatterns)
    ? configured.ignorePatterns.filter((f) => typeof f === 'string')
    : []),
];

// Config files sitting at workspace roots - the clone-prone set that lives
// outside the scanned src/e2e/scripts dirs. `names`/`dirs` parameters let
// specs exercise the enumeration without depending on ambient gateConfig.
export function configFiles(root, names = CONFIG_FILE_NAMES) {
  const files = [];
  for (const dir of workspaceDirs(root)) {
    for (const name of names) {
      const rel = path.join(dir, name);
      if (existsSync(path.join(root, rel))) files.push(rel);
    }
  }
  return files;
}

export function scanPaths(root, dirs = SCAN_DIRS) {
  return [
    ...dirs.filter((dir) => existsSync(path.join(root, dir))),
    ...configFiles(root),
  ];
}

function main() {
  const paths = scanPaths(ROOT);
  if (paths.length === 0) {
    // No scan surface configured or present - jscpd with zero path args
    // would silently scan the whole repo, so skip cleanly instead.
    log.info('check-duplicate-code: no scan paths - nothing to check');
    return;
  }
  const require = createRequire(import.meta.url);
  const jscpdBin = require.resolve('jscpd/run-jscpd.js');
  const result = spawnSync(
    process.execPath,
    [
      jscpdBin,
      ...paths,
      '--min-lines',
      '5',
      '--min-tokens',
      '40',
      '--ignore-pattern',
      IGNORE_PATTERNS.join(','),
      ...IGNORES.flatMap((pattern) => ['--ignore', pattern]),
      '--reporters',
      'console',
      '--exit-code',
      '1',
    ],
    { cwd: ROOT, stdio: 'inherit' },
  );
  if (result.error) {
    log.error(
      `check-duplicate-code: failed to run jscpd - ${result.error.message}`,
    );
    process.exit(1);
  }
  process.exit(result.status ?? 1);
}

const invokedAsScript =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedAsScript) main();
