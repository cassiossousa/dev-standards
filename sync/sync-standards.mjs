#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
// Vendors canonical files from the dev-standards submodule into a consumer
// repo, and verifies the vendored tree has not drifted. Zero dependencies;
// deterministic output (sorted traversal, no timestamps).
//
// Usage: node sync-standards.mjs <apply|check|list> [--root <dir>] [--prune]
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const LOCKFILE = '.standards-sync.json';
const MARKER_RE = /<!-- dev-standards:begin ([a-z0-9-]+) -->/g;
const PROFILES_PATH = fileURLToPath(
  new URL('./profiles.json', import.meta.url),
);

function fail(message) {
  const error = new Error(message);
  error.isUsage = true;
  throw error;
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

// Managed content is text; consumers may check out CRLF (autocrlf) while
// the submodule holds LF (or vice versa). Compare and store LF-normalized
// bytes so line-ending differences never register as drift.
export function normalizeEol(buffer) {
  if (!buffer.includes(0x0d)) return buffer;
  const out = [];
  for (let i = 0; i < buffer.length; i += 1) {
    if (buffer[i] === 0x0d && buffer[i + 1] === 0x0a) continue;
    out.push(buffer[i]);
  }
  return Buffer.from(out);
}

// Rejects absolute paths, drive letters, and `..` escapes. Returns the
// normalized relative path with forward slashes for stable reporting.
export function safeRelPath(value, what) {
  if (typeof value !== 'string' || value.trim() === '') {
    fail(`${what} must be a non-empty string`);
  }
  if (path.isAbsolute(value) || /^[a-zA-Z]:[\\/]/.test(value)) {
    fail(`${what} must be relative, got "${value}"`);
  }
  const normalized = path.normalize(value);
  if (
    normalized === '..' ||
    normalized === '.' ||
    normalized.startsWith(`..${path.sep}`)
  ) {
    fail(`${what} must be a path inside the repository, got "${value}"`);
  }
  if (normalized.split(path.sep).includes('..')) {
    fail(`${what} contains a ".." segment: "${value}"`);
  }
  return normalized.split(path.sep).join('/').replace(/\/+$/, '');
}

// Profile catalog is canonical data shipped next to this engine. Consumers
// reference a profile by name in standards.config.json instead of repeating
// the same files[] mappings; explicit files[] entries still win on target
// collisions so repos can always opt out of a single vendored file.
function loadProfiles() {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(PROFILES_PATH, 'utf8'));
  } catch (error) {
    fail(`cannot load sync/profiles.json: ${error.message}`);
  }
  if (
    parsed.version !== 1 ||
    typeof parsed.profiles !== 'object' ||
    parsed.profiles === null
  ) {
    fail(
      'sync/profiles.json: unsupported shape (expected {"version":1,"profiles":{...}})',
    );
  }
  return parsed.profiles;
}

// Flattens a profile definition into its effective {from,to} list. A profile
// is either a bare array of mappings or {extends, files}; `extends` chains
// resolve parent-first so a child entry overrides a parent entry on the same
// `to` target (last write wins within the resolved list).
function resolveProfileEntries(profiles, name, chain = []) {
  if (chain.includes(name)) {
    fail(`profile "${name}" extends cycle: ${[...chain, name].join(' -> ')}`);
  }
  const definition = profiles[name];
  if (definition === undefined) {
    fail(
      `profile "${name}" not found (referenced by "${chain[chain.length - 1] ?? 'standards.config.json'}")`,
    );
  }
  if (Array.isArray(definition)) {
    return definition;
  }
  if (
    typeof definition === 'object' &&
    definition !== null &&
    Array.isArray(definition.files)
  ) {
    if (
      definition.extends !== undefined &&
      typeof definition.extends !== 'string'
    ) {
      fail(`profile "${name}": "extends" must be a profile name string`);
    }
    const base =
      definition.extends === undefined
        ? []
        : resolveProfileEntries(profiles, definition.extends, [...chain, name]);
    return [...base, ...definition.files];
  }
  fail(`profile "${name}" must be an array of mappings or {"extends","files"}`);
}

export function loadConfig(root) {
  const configPath = path.join(root, 'standards.config.json');
  if (!existsSync(configPath)) {
    fail(`standards.config.json not found in ${root} - see sync/README.md`);
  }
  let config;
  try {
    config = JSON.parse(readFileSync(configPath, 'utf8'));
  } catch (error) {
    fail(`standards.config.json is not valid JSON: ${error.message}`);
  }
  if (config.version !== 1) {
    fail(
      `standards.config.json: unsupported version ${JSON.stringify(config.version)} (expected 1)`,
    );
  }
  config.submodulePath = safeRelPath(
    config.submodulePath ?? '.standards',
    'submodulePath',
  );

  const profiles = loadProfiles();
  // Profile mappings resolve first; explicit files[] entries are merged on
  // top so a repo can override any single profile target.
  const byTarget = new Map();
  if (config.profile !== undefined) {
    if (typeof config.profile !== 'string') {
      fail('standards.config.json: "profile" must be a string');
    }
    if (!(config.profile in profiles)) {
      fail(
        `standards.config.json: unknown profile "${config.profile}" (known: ${Object.keys(profiles).toSorted().join(', ')})`,
      );
    }
    const profileEntries = resolveProfileEntries(profiles, config.profile);
    profileEntries.forEach((entry, index) => {
      const from = safeRelPath(
        entry?.from,
        `profile "${config.profile}" files[${index}].from`,
      );
      const to = safeRelPath(
        entry?.to,
        `profile "${config.profile}" files[${index}].to`,
      );
      byTarget.set(to, { from, to });
    });
  }
  const explicitFiles = config.files ?? [];
  if (!Array.isArray(explicitFiles)) {
    fail(
      'standards.config.json: "files" must be an array of {from, to} mappings',
    );
  }
  const explicitTargets = new Set();
  explicitFiles.forEach((entry, index) => {
    if (typeof entry !== 'object' || entry === null) {
      fail(`standards.config.json: files[${index}] must be an object`);
    }
    const from = safeRelPath(entry.from, `files[${index}].from`);
    const to = safeRelPath(entry.to, `files[${index}].to`);
    if (explicitTargets.has(to)) {
      fail(`standards.config.json: duplicate mapping target "${to}"`);
    }
    explicitTargets.add(to);
    byTarget.set(to, { from, to });
  });
  config.files = [...byTarget.values()];
  for (const { to } of config.files) {
    if (
      to === config.submodulePath ||
      to.startsWith(`${config.submodulePath}/`)
    ) {
      fail(
        `mapping target "${to}" must not write inside the submodule path "${config.submodulePath}"`,
      );
    }
    if (to === '.git' || to.startsWith('.git/')) {
      fail(`mapping target "${to}" must not write inside .git`);
    }
  }
  config.agentsMd = config.agentsMd ?? { file: 'AGENTS.md', fragments: [] };
  config.agentsMd.file = safeRelPath(config.agentsMd.file, 'agentsMd.file');
  if (!Array.isArray(config.agentsMd.fragments)) {
    fail(
      'standards.config.json: agentsMd.fragments must be an array of fragment names',
    );
  }
  config.agentsMd.fragments = config.agentsMd.fragments.map((name, index) => {
    if (typeof name !== 'string' || !/^[a-z0-9-]+$/.test(name)) {
      fail(
        `agentsMd.fragments[${index}] must match [a-z0-9-]+, got ${JSON.stringify(name)}`,
      );
    }
    return name;
  });
  return config;
}

function* walkFiles(dir, prefix = '') {
  const entries = readdirSync(dir, { withFileTypes: true }).toSorted((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* walkFiles(abs, rel);
    } else if (entry.isFile()) {
      yield { rel, abs };
    }
  }
}

// Expands every files[] mapping into { dstRel -> { srcAbs, isDir } }.
// Directory mappings copy their whole tree under the target directory.
export function collectMappings(config, root) {
  const submoduleDir = path.join(root, config.submodulePath);
  if (!existsSync(submoduleDir)) {
    fail(
      `submodule "${config.submodulePath}" not found - run \`git submodule update --init\``,
    );
  }
  const outputs = new Map();
  for (const mapping of config.files) {
    const src = path.join(submoduleDir, ...mapping.from.split('/'));
    if (!existsSync(src)) {
      fail(`mapping source not found: ${config.submodulePath}/${mapping.from}`);
    }
    const stat = statSync(src);
    if (stat.isDirectory()) {
      for (const file of walkFiles(src)) {
        const dstRel = `${mapping.to}/${file.rel}`;
        if (outputs.has(dstRel)) {
          fail(`mapping collision: two sources write "${dstRel}"`);
        }
        outputs.set(dstRel, { srcAbs: file.abs });
      }
    } else if (stat.isFile()) {
      if (outputs.has(mapping.to)) {
        fail(`mapping collision: two sources write "${mapping.to}"`);
      }
      outputs.set(mapping.to, { srcAbs: src });
    } else {
      fail(`mapping source is neither file nor directory: ${mapping.from}`);
    }
  }
  return outputs;
}

function readFragment(submoduleDir, name) {
  const fragmentPath = path.join(submoduleDir, 'agents-md', `${name}.md`);
  if (!existsSync(fragmentPath)) {
    fail(`agents-md fragment "${name}" not found at ${fragmentPath}`);
  }
  return normalizeEol(readFileSync(fragmentPath)).toString('utf8').trim();
}

function markerBlock(name, content) {
  return `<!-- dev-standards:begin ${name} -->\n${content}\n<!-- dev-standards:end ${name} -->`;
}

// Replaces each declared fragment's marked block in `content` with the
// canonical fragment text. Fails on missing, duplicated, or undeclared
// marker blocks so AGENTS.md drift is always loud.
export function renderAgentsMd(content, config, submoduleDir) {
  const declared = new Set(config.agentsMd.fragments);
  const present = new Set();
  for (const match of content.matchAll(MARKER_RE)) {
    if (present.has(match[1])) {
      fail(`AGENTS.md: duplicate begin marker for fragment "${match[1]}"`);
    }
    present.add(match[1]);
  }
  for (const name of present) {
    if (!declared.has(name)) {
      fail(
        `AGENTS.md: marker block "${name}" is not declared in agentsMd.fragments - remove the block or declare the fragment`,
      );
    }
  }
  let rendered = content;
  for (const name of config.agentsMd.fragments) {
    const begin = `<!-- dev-standards:begin ${name} -->`;
    const end = `<!-- dev-standards:end ${name} -->`;
    const beginIndex = rendered.indexOf(begin);
    const endIndex = rendered.indexOf(end, beginIndex === -1 ? 0 : beginIndex);
    if (beginIndex === -1 || endIndex === -1) {
      fail(
        `AGENTS.md: missing marker block for fragment "${name}" - add\n${begin}\n...\n${end}\nthen re-run apply`,
      );
    }
    const inner = rendered.slice(beginIndex + begin.length, endIndex);
    if (inner.includes('dev-standards:begin')) {
      fail(
        `AGENTS.md: marker blocks must not nest - check ordering around "${name}"`,
      );
    }
    const fragment = readFragment(submoduleDir, name);
    rendered =
      rendered.slice(0, beginIndex) +
      markerBlock(name, fragment) +
      rendered.slice(endIndex + end.length);
  }
  return rendered;
}

// Git hook environments (pre-push, pre-commit) export GIT_DIR,
// GIT_INDEX_FILE, GIT_QUARANTINE_PATH and friends pointing at the
// caller's repo. Child git commands must not inherit them - fixture
// repos and submodule rev-parses would resolve against the wrong
// repository and report phantom pin drift.
export function gitEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_')) delete env[key];
  }
  return env;
}

function submoduleSha(root, config) {
  const submoduleDir = path.join(root, config.submodulePath);
  const result = spawnSync('git', ['-C', submoduleDir, 'rev-parse', 'HEAD'], {
    encoding: 'utf8',
    env: gitEnv(),
  });
  if (result.status !== 0) {
    fail(
      `cannot resolve HEAD of "${config.submodulePath}" - is it an initialized git submodule?`,
    );
  }
  return result.stdout.trim();
}

function lockfilePath(root) {
  return path.join(root, LOCKFILE);
}

function readLockfile(root) {
  const file = lockfilePath(root);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return { invalidJson: true };
  }
}

// Computes the full expected managed tree: vendored files plus the rendered
// AGENTS.md. Returns Map<dstRel, Buffer> and the agentsMd target rel path.
export function expectedTree(root, config) {
  const submoduleDir = path.join(root, config.submodulePath);
  const outputs = collectMappings(config, root);
  const expected = new Map();
  for (const [dstRel, { srcAbs }] of outputs) {
    expected.set(dstRel, normalizeEol(readFileSync(srcAbs)));
  }
  const agentsRel = config.agentsMd.file;
  if (config.agentsMd.fragments.length > 0) {
    if (expected.has(agentsRel)) {
      fail(
        `agentsMd.file "${agentsRel}" collides with a files[] mapping target`,
      );
    }
    const agentsPath = path.join(root, ...agentsRel.split('/'));
    if (!existsSync(agentsPath)) {
      fail(`${agentsRel} not found - agentsMd fragments need a target file`);
    }
    const current = normalizeEol(readFileSync(agentsPath)).toString('utf8');
    expected.set(
      agentsRel,
      Buffer.from(renderAgentsMd(current, config, submoduleDir), 'utf8'),
    );
  }
  return expected;
}

export function apply(root, { prune = false } = {}) {
  const config = loadConfig(root);
  const sha = submoduleSha(root, config);
  const expected = expectedTree(root, config);
  const managedFiles = new Map();
  for (const [dstRel, bytes] of expected) {
    const dstAbs = path.join(root, ...dstRel.split('/'));
    mkdirSync(path.dirname(dstAbs), { recursive: true });
    writeFileSync(dstAbs, bytes);
    if (dstRel !== config.agentsMd.file) {
      managedFiles.set(dstRel, sha256(bytes));
    }
  }
  const previous = readLockfile(root);
  const carried = {};
  const pruned = [];
  const keptModified = [];
  if (previous && !previous.invalidJson && previous.files) {
    for (const [staleRel, staleHash] of Object.entries(previous.files)) {
      if (managedFiles.has(staleRel)) continue;
      const staleAbs = path.join(root, ...staleRel.split('/'));
      if (!existsSync(staleAbs)) continue;
      const currentHash = sha256(normalizeEol(readFileSync(staleAbs)));
      if (prune && currentHash === staleHash) {
        rmSync(staleAbs, { force: true });
        pruned.push(staleRel);
      } else if (prune) {
        // Repo modified the file after vendoring - it may be repo-owned now.
        keptModified.push(staleRel);
        carried[staleRel] = staleHash;
      } else {
        // Keep the stale entry so `check` goes on flagging the orphan.
        carried[staleRel] = staleHash;
      }
    }
  }
  const lockfile = {
    version: 1,
    submoduleSha: sha,
    files: Object.fromEntries(
      [...managedFiles.entries(), ...Object.entries(carried)].toSorted(
        ([a], [b]) => a.localeCompare(b),
      ),
    ),
  };
  writeFileSync(lockfilePath(root), `${JSON.stringify(lockfile, null, 2)}\n`);
  return { written: expected.size, pruned, keptModified };
}

export function check(root) {
  const problems = [];
  const config = loadConfig(root);
  const lockfile = readLockfile(root);
  if (!lockfile) {
    problems.push(
      `${LOCKFILE} missing - run \`node sync-standards.mjs apply\``,
    );
    return problems;
  }
  if (lockfile.invalidJson) {
    problems.push(`${LOCKFILE} is not valid JSON - run apply to regenerate`);
    return problems;
  }
  let expected;
  try {
    expected = expectedTree(root, config);
  } catch (error) {
    problems.push(error.message);
    return problems;
  }
  for (const [dstRel, bytes] of expected) {
    const dstAbs = path.join(root, ...dstRel.split('/'));
    if (!existsSync(dstAbs)) {
      problems.push(`missing vendored file: ${dstRel}`);
      continue;
    }
    const actual = normalizeEol(readFileSync(dstAbs));
    if (!actual.equals(bytes)) {
      problems.push(`drifted vendored file: ${dstRel}`);
    }
  }
  for (const staleRel of Object.keys(lockfile.files ?? {})) {
    if (!expected.has(staleRel)) {
      problems.push(
        `orphaned vendored file (no longer in standards.config.json): ${staleRel} - run apply --prune`,
      );
    }
  }
  try {
    const actualSha = submoduleSha(root, config);
    if (lockfile.submoduleSha !== actualSha) {
      problems.push(
        `submodule pin drift: lockfile has ${lockfile.submoduleSha}, .standards is at ${actualSha} - run apply`,
      );
    }
  } catch (error) {
    problems.push(error.message);
  }
  return problems;
}

export function list(root) {
  const config = loadConfig(root);
  const outputs = collectMappings(config, root);
  const rows = [...outputs.entries()]
    .map(([dstRel, { srcAbs }]) => ({
      dstRel,
      srcRel: path.relative(root, srcAbs).split(path.sep).join('/'),
    }))
    .toSorted((a, b) => a.dstRel.localeCompare(b.dstRel));
  return rows;
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const options = { root: process.cwd(), prune: false };
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === '--root') {
      if (rest[i + 1] === undefined) fail('--root requires a path');
      options.root = path.resolve(rest[i + 1]);
      i += 1;
    } else if (rest[i] === '--prune') {
      options.prune = true;
    } else {
      fail(`unknown argument: ${rest[i]}`);
    }
  }
  return { command, options };
}

function main() {
  const { command, options } = parseArgs(process.argv.slice(2));
  if (!['apply', 'check', 'list'].includes(command)) {
    fail(
      'usage: sync-standards.mjs <apply|check|list> [--root <dir>] [--prune]',
    );
  }
  if (command === 'apply') {
    const result = apply(options.root, { prune: options.prune });
    const extras = [
      result.pruned.length ? `pruned ${result.pruned.length}` : '',
      result.keptModified.length
        ? `kept ${result.keptModified.length} modified orphan(s)`
        : '',
    ]
      .filter(Boolean)
      .join(', ');
    console.log(
      `applied ${result.written} managed file(s)${extras ? `, ${extras}` : ''}`,
    );
  } else if (command === 'check') {
    const problems = check(options.root);
    if (problems.length > 0) {
      console.error('standards drift detected:');
      for (const problem of problems) console.error(`  - ${problem}`);
      process.exitCode = 1;
    } else {
      console.log('standards check: clean');
    }
  } else {
    for (const row of list(options.root)) {
      console.log(`${row.dstRel}  <-  ${row.srcRel}`);
    }
  }
}

const invokedAsScript =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedAsScript) {
  try {
    main();
  } catch (error) {
    console.error(`sync-standards: ${error.message}`);
    process.exitCode = 1;
  }
}
