import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { createLogger } from './logger.mjs';
import { gateConfig } from './gate-config.mjs';
import { resolveRootArg } from './repo-root.mjs';
import { walk } from './walk.mjs';

// Every environment variable an app documents in .env.example must actually
// be referenced - undocumented vars are invisible to anyone setting up the
// repo, and stale docs rot into misinformation. The reverse direction (code
// reads a var .env.example doesn't list) is enforced earlier and with full
// AST coverage by eslint-plugin-env-example's no-undeclared-env rule; this
// gate keeps only the stale-docs half plus the fileEnv/vite-env.d.ts read
// forms the plugin can't see. Scans import.meta.env/process.env/fileEnv
// member access plus viteEnv.d.ts declarations, per app workspace.

const log = createLogger('check-environment-variables');
const ROOT = resolveRootArg();
// Directories that contain app workspaces with .env.example files -
// standards.config.json -> gateConfig.environmentVariables.dirs overrides
// the monorepo default.
const APPS_DIRS = (
  Array.isArray(gateConfig().environmentVariables?.dirs)
    ? gateConfig().environmentVariables.dirs
    : ['apps']
).map((dir) => path.join(ROOT, dir));

// Vite builtins and Node conventions - never documented in .env.example.
const BUILTIN_VARS = new Set([
  'DEV',
  'PROD',
  'MODE',
  'BASE_URL',
  'SSR',
  'NODE_ENV',
]);

const ENV_ACCESS =
  /\b(?:import\.meta\.env|process\.env|fileEnv)\.([A-Z][A-Z0-9_]*)/g;
const ENV_ASSIGNMENT = /\bprocess\.env\.([A-Z][A-Z0-9_]*)\s*=(?!=)/g;
const VITE_DECLARATION = /\breadonly\s+(VITE_[A-Z0-9_]+)\??:/g;
const ENV_EXAMPLE_KEY = /^\s*#?\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/;

// Specs are test scaffolding, not shipped config surface - they may read
// env vars (.env fixtures, process.env setup) that need no documentation.
function isScannableSource(file) {
  return (
    /\.(ts|tsx|mts|cts)$/.test(file) &&
    !/\.(spec|test)\.[tj]sx?$/.test(file) &&
    statSync(file, { throwIfNoEntry: false })?.isFile() === true
  );
}

// Vars vite.config assigns itself (e.g. PORTFOLIO_ROOT for its plugins)
// are plumbing, not configuration - never documented. Only the config
// file counts: spec files legitimately assign process.env in test setup.
function configAssignedVars(appDir) {
  const assigned = new Set();
  const configFile = path.join(appDir, 'vite.config.ts');
  if (!statSync(configFile, { throwIfNoEntry: false })?.isFile()) {
    return assigned;
  }
  for (const match of readFileSync(configFile, 'utf8').matchAll(
    ENV_ASSIGNMENT,
  )) {
    const name = match[1];
    if (name !== undefined) assigned.add(name);
  }
  return assigned;
}

function collectFileVars(file, found) {
  const text = readFileSync(file, 'utf8');
  for (const match of text.matchAll(ENV_ACCESS)) {
    const name = match[1];
    if (name !== undefined && !BUILTIN_VARS.has(name)) found.add(name);
  }
  for (const match of text.matchAll(VITE_DECLARATION)) {
    const name = match[1];
    if (name !== undefined) found.add(name);
  }
}

function referencedVars(appDir) {
  const found = new Set();
  const assigned = configAssignedVars(appDir);
  const candidates = [
    path.join(appDir, 'vite.config.ts'),
    ...walk(path.join(appDir, 'src')),
  ];
  for (const file of candidates) {
    if (isScannableSource(file)) collectFileVars(file, found);
  }
  for (const name of assigned) found.delete(name);
  return found;
}

function documentedVars(examplePath) {
  const found = new Set();
  for (const line of readFileSync(examplePath, 'utf8').split('\n')) {
    const match = ENV_EXAMPLE_KEY.exec(line);
    const key = match?.[1];
    if (key !== undefined) found.add(key);
  }
  return found;
}

function checkApp(appDir) {
  const appName = path
    .relative(ROOT, appDir)
    .split(path.sep)
    .join('/');
  const examplePath = path.join(appDir, '.env.example');
  const referenced = referencedVars(appDir);
  const documented = documentedVars(examplePath);

  const stale = [...documented]
    .filter((name) => !referenced.has(name))
    .toSorted();

  if (stale.length === 0) {
    log.info(`Env check OK: ${appName}`);
    return true;
  }

  for (const name of stale) {
    log.error(
      `${appName}: ${name} is documented in .env.example but never referenced`,
    );
  }
  return false;
}

let ok = true;
for (const appsDir of APPS_DIRS) {
  if (!statSync(appsDir, { throwIfNoEntry: false })?.isDirectory()) continue;
  const apps = readdirSync(appsDir).filter((entry) =>
    statSync(path.join(appsDir, entry)).isDirectory(),
  );
  for (const app of apps.toSorted()) {
    ok = checkApp(path.join(appsDir, app)) && ok;
  }
}

if (!ok) {
  log.error('Env var documentation check failed.');
  process.exit(1);
}
