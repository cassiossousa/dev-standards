import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  apply,
  check,
  gitEnv,
  loadConfig,
  renderAgentsMd,
  safeRelPath,
} from './sync-standards.mjs';

let root;

function git(args) {
  const result = spawnSync('git', args, {
    encoding: 'utf8',
    env: gitEnv(),
  });
  assert.equal(
    result.status,
    0,
    `git ${args.join(' ')} failed: ${result.stderr}`,
  );
  return result.stdout.trim();
}

function writeStd(rel, content) {
  const abs = path.join(root, '.standards', ...rel.split('/'));
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, content);
}

function writeConsumer(rel, content) {
  const abs = path.join(root, ...rel.split('/'));
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, content);
}

function readConsumer(rel) {
  return readFileSync(path.join(root, ...rel.split('/')), 'utf8');
}

function baseConfig(overrides = {}) {
  return {
    version: 1,
    submodulePath: '.standards',
    files: [{ from: 'gates/check-foo.mjs', to: 'scripts/check-foo.mjs' }],
    agentsMd: { file: 'AGENTS.md', fragments: [] },
    ...overrides,
  };
}

function writeConfig(config) {
  writeConsumer('standards.config.json', JSON.stringify(config, null, 2));
}

// Two vendored gate files wired into a consumer config - shared setup for
// the drift/orphan/prune specs.
function seedTwoGateConsumer() {
  writeStd('gates/check-foo.mjs', 'export const x = 1;\n');
  writeStd('gates/check-bar.mjs', 'export const z = 3;\n');
  writeConfig(
    baseConfig({
      files: [
        { from: 'gates/check-foo.mjs', to: 'scripts/check-foo.mjs' },
        { from: 'gates/check-bar.mjs', to: 'scripts/check-bar.mjs' },
      ],
    }),
  );
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'sync-standards-'));
  mkdirSync(path.join(root, '.standards'), { recursive: true });
  git(['init', '-q', path.join(root, '.standards')]);
  git([
    '-C',
    path.join(root, '.standards'),
    '-c',
    'user.email=t@t',
    '-c',
    'user.name=t',
    'commit',
    '--allow-empty',
    '-qm',
    'init',
  ]);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('gitEnv', () => {
  it('strips GIT_* hook variables so child git resolves the right repo', () => {
    const env = gitEnv();
    for (const key of Object.keys(env)) {
      assert.ok(!key.startsWith('GIT_'), `${key} leaked into git env`);
    }
  });
});

describe('safeRelPath', () => {
  it('accepts normal relative paths', () => {
    assert.equal(
      safeRelPath('scripts/check-foo.mjs', 'to'),
      'scripts/check-foo.mjs',
    );
    assert.equal(safeRelPath('agents/skills/x/', 'to'), 'agents/skills/x');
  });

  it('rejects traversal, absolute, and dot paths', () => {
    for (const bad of [
      '../escape',
      'a/../../b',
      '/abs/path',
      'C:\\win',
      '.',
      '',
    ]) {
      assert.throws(
        () => safeRelPath(bad, 'to'),
        /must be|non-empty/,
        `expected rejection for ${JSON.stringify(bad)}`,
      );
    }
  });
});

describe('loadConfig', () => {
  it('rejects missing config and bad versions', () => {
    assert.throws(() => loadConfig(root), /standards\.config\.json not found/);
    writeConfig({ version: 2 });
    assert.throws(() => loadConfig(root), /unsupported version/);
  });

  it('rejects duplicate mapping targets', () => {
    writeConfig(
      baseConfig({
        files: [
          { from: 'a.mjs', to: 'scripts/same.mjs' },
          { from: 'b.mjs', to: 'scripts/same.mjs' },
        ],
      }),
    );
    assert.throws(() => loadConfig(root), /duplicate mapping target/);
  });

  it('rejects targets inside the submodule path', () => {
    writeConfig(
      baseConfig({ files: [{ from: 'a.mjs', to: '.standards/a.mjs' }] }),
    );
    assert.throws(
      () => loadConfig(root),
      /must not write inside the submodule/,
    );
  });
});

describe('apply + check', () => {
  it('vendors files, writes the lockfile, and checks clean', () => {
    writeStd('gates/check-foo.mjs', 'export const x = 1;\n');
    writeStd('gates/lib/helper.mjs', 'export const y = 2;\n');
    writeConfig(
      baseConfig({
        files: [
          { from: 'gates/check-foo.mjs', to: 'scripts/check-foo.mjs' },
          { from: 'gates/lib/', to: 'scripts/lib/' },
        ],
      }),
    );
    const result = apply(root);
    assert.equal(result.written, 2);
    assert.equal(
      readConsumer('scripts/check-foo.mjs'),
      'export const x = 1;\n',
    );
    assert.equal(
      readConsumer('scripts/lib/helper.mjs'),
      'export const y = 2;\n',
    );
    const lockfile = JSON.parse(readConsumer('.standards-sync.json'));
    assert.equal(lockfile.version, 1);
    assert.ok(lockfile.submoduleSha);
    assert.deepEqual(Object.keys(lockfile.files).toSorted(), [
      'scripts/check-foo.mjs',
      'scripts/lib/helper.mjs',
    ]);
    assert.deepEqual(check(root), []);
  });

  it('is idempotent', () => {
    writeStd('gates/check-foo.mjs', 'export const x = 1;\n');
    writeConfig(baseConfig());
    apply(root);
    apply(root);
    assert.deepEqual(check(root), []);
  });

  it('treats CRLF and LF vendored content as identical', () => {
    writeStd(
      'gates/check-foo.mjs',
      'export const x = 1;\r\nexport const y = 2;\r\n',
    );
    writeConfig(baseConfig());
    apply(root);
    assert.equal(
      readConsumer('scripts/check-foo.mjs'),
      'export const x = 1;\nexport const y = 2;\n',
    );
    // A formatter or autocrlf checkout flipping EOL must not register as drift.
    writeConsumer(
      'scripts/check-foo.mjs',
      'export const x = 1;\r\nexport const y = 2;\r\n',
    );
    assert.deepEqual(check(root), []);
  });

  it('detects drifted, missing, and orphaned vendored files', () => {
    seedTwoGateConsumer();
    apply(root);
    writeConsumer('scripts/check-foo.mjs', 'export const x = 999;\n');
    rmSync(path.join(root, 'scripts', 'check-bar.mjs'));
    const problems = check(root).join('\n');
    assert.match(problems, /drifted vendored file: scripts\/check-foo\.mjs/);
    assert.match(problems, /missing vendored file: scripts\/check-bar\.mjs/);

    writeConfig(baseConfig());
    const orphanProblems = check(root).join('\n');
    assert.match(
      orphanProblems,
      /orphaned vendored file .*scripts\/check-bar\.mjs/,
    );
    assert.match(orphanProblems, /apply --prune/);
  });

  it('prunes orphans only with --prune', () => {
    seedTwoGateConsumer();
    apply(root);
    writeConfig(baseConfig());
    apply(root);
    assert.equal(existsSync(path.join(root, 'scripts', 'check-bar.mjs')), true);
    apply(root, { prune: true });
    assert.equal(
      existsSync(path.join(root, 'scripts', 'check-bar.mjs')),
      false,
    );
    assert.deepEqual(check(root), []);
  });

  it('detects submodule pin drift', () => {
    writeStd('gates/check-foo.mjs', 'export const x = 1;\n');
    writeConfig(baseConfig());
    apply(root);
    writeStd('gates/check-foo.mjs', 'export const x = 2;\n');
    git(['-C', path.join(root, '.standards'), 'add', '-A']);
    git([
      '-C',
      path.join(root, '.standards'),
      '-c',
      'user.email=t@t',
      '-c',
      'user.name=t',
      'commit',
      '-qm',
      'bump',
    ]);
    const problems = check(root).join('\n');
    assert.match(problems, /submodule pin drift/);
  });

  it('fails when the mapping source does not exist', () => {
    writeConfig(baseConfig());
    assert.throws(() => apply(root), /mapping source not found/);
  });
});

describe('profiles', () => {
  it('expands a named profile into merged file mappings', () => {
    writeConfig({ version: 1, profile: 'minimal' });
    const config = loadConfig(root);
    const targets = new Set(config.files.map((f) => f.to));
    assert.ok(targets.has('scripts/repo-root.mjs'));
    assert.ok(targets.has('scripts/verify-all.mjs'));
    assert.ok(targets.has('orchestrators/script-orchestrator.mjs'));
    assert.ok(targets.has('.husky'), 'husky hooks map as a directory');
    assert.ok(
      !targets.has('scripts/check-ascii.mjs'),
      'minimal must not include check gates',
    );
    assert.ok(
      !targets.has('.agents/skills/'),
      'minimal must not include agent skills',
    );
  });

  it('resolves extends chains so standard inherits minimal and full inherits standard', () => {
    writeConfig({ version: 1, profile: 'standard' });
    const standard = new Set(loadConfig(root).files.map((f) => f.to));
    assert.ok(
      standard.has('scripts/repo-root.mjs'),
      'standard inherits minimal',
    );
    assert.ok(
      standard.has('scripts/check-ascii.mjs'),
      'standard adds check gates',
    );
    assert.ok(
      !standard.has('.agents/skills'),
      'standard excludes agent skills',
    );

    writeConfig({ version: 1, profile: 'full' });
    const full = new Set(loadConfig(root).files.map((f) => f.to));
    assert.ok(full.has('scripts/check-ascii.mjs'), 'full inherits standard');
    assert.ok(
      full.has('.devin/config.json'),
      'full inherits standard agent hooks',
    );
    assert.ok(full.has('.agents/skills'), 'full adds agent skills');
    assert.ok(full.has('.agents/agents'), 'full adds agent profiles');
  });

  it('rejects unknown profiles and non-string profile values', () => {
    writeConfig({ version: 1, profile: 'nope' });
    assert.throws(() => loadConfig(root), /unknown profile "nope"/);
    writeConfig({ version: 1, profile: 42 });
    assert.throws(() => loadConfig(root), /"profile" must be a string/);
  });

  it('lets explicit files[] override a profile target', () => {
    writeConfig({
      version: 1,
      profile: 'minimal',
      files: [
        { from: 'gates/custom-repo-root.mjs', to: 'scripts/repo-root.mjs' },
      ],
    });
    const config = loadConfig(root);
    const entry = config.files.find((f) => f.to === 'scripts/repo-root.mjs');
    assert.equal(entry.from, 'gates/custom-repo-root.mjs');
    assert.equal(
      config.files.filter((f) => f.to === 'scripts/repo-root.mjs').length,
      1,
    );
  });

  it('still rejects duplicate targets within explicit files[]', () => {
    writeConfig({
      version: 1,
      profile: 'minimal',
      files: [
        { from: 'a.mjs', to: 'scripts/dup.mjs' },
        { from: 'b.mjs', to: 'scripts/dup.mjs' },
      ],
    });
    assert.throws(() => loadConfig(root), /duplicate mapping target/);
  });

  // Dir mappings arrive with the trailing slash stripped; the engine tells
  // them apart from file mappings by statSync-ing the source at apply time.
  // The fixture must therefore materialize known dir sources as directories.
  const PROFILE_DIR_SOURCES = new Set([
    'hooks/husky',
    'gates/new-code',
    'agents/skills',
    'agents/agents',
  ]);

  function writeProfileFixture(config, { skipSource } = {}) {
    for (const mapping of config.files) {
      if (mapping.from === skipSource) continue;
      if (PROFILE_DIR_SOURCES.has(mapping.from)) {
        writeStd(`${mapping.from}/probe.txt`, 'probe\n');
      } else {
        writeStd(mapping.from, `// ${mapping.from}\n`);
      }
    }
  }

  it('vendors a full profile end-to-end and checks clean', () => {
    writeConfig({ version: 1, profile: 'minimal' });
    writeProfileFixture(loadConfig(root));
    const result = apply(root);
    assert.ok(
      result.written > 20,
      `expected many vendored files, got ${result.written}`,
    );
    assert.equal(
      readConsumer('scripts/repo-root.mjs'),
      '// gates/repo-root.mjs\n',
    );
    assert.equal(readConsumer('.husky/probe.txt'), 'probe\n');
    assert.deepEqual(check(root), []);
  });

  it('fails apply when a profile source is missing (falsification)', () => {
    writeConfig({ version: 1, profile: 'minimal' });
    writeProfileFixture(loadConfig(root), {
      skipSource: 'gates/repo-root.mjs',
    });
    assert.throws(
      () => apply(root),
      /mapping source not found: \.standards\/gates\/repo-root\.mjs/,
    );
  });

  it('allows configs with neither profile nor files (agentsMd-only consumers)', () => {
    writeConfig({
      version: 1,
      submodulePath: '.standards',
      agentsMd: { file: 'AGENTS.md', fragments: [] },
    });
    writeConsumer('AGENTS.md', '# Repo\n');
    const result = apply(root);
    assert.equal(result.written, 0);
    assert.deepEqual(check(root), []);
  });
});

function writeAgentsMdConfig() {
  writeConfig(
    baseConfig({
      files: [],
      agentsMd: { file: 'AGENTS.md', fragments: ['universal-rules'] },
    }),
  );
}

describe('agentsMd fragments', () => {
  const agents = [
    '# My Repo',
    '',
    '<!-- dev-standards:begin universal-rules -->',
    'old content',
    '<!-- dev-standards:end universal-rules -->',
    '',
    'repo-specific tail',
    '',
  ].join('\n');

  it('renders canonical fragment content between markers', () => {
    writeStd(
      'agents-md/universal-rules.md',
      '# Canonical rules\n\nDo the thing.\n',
    );
    writeConsumer('AGENTS.md', agents);
    writeAgentsMdConfig();
    apply(root);
    const rendered = readConsumer('AGENTS.md');
    assert.match(
      rendered,
      /begin universal-rules -->\n# Canonical rules\n\nDo the thing\.\n<!-- dev-standards:end universal-rules -->/,
    );
    assert.match(rendered, /repo-specific tail/);
    assert.deepEqual(check(root), []);
  });

  it('detects drift inside a marked block', () => {
    writeStd('agents-md/universal-rules.md', 'canonical\n');
    writeConsumer('AGENTS.md', agents);
    writeConfig(
      baseConfig({
        files: [],
        agentsMd: { file: 'AGENTS.md', fragments: ['universal-rules'] },
      }),
    );
    apply(root);
    writeConsumer(
      'AGENTS.md',
      readConsumer('AGENTS.md').replace('canonical', 'tampered'),
    );
    assert.match(check(root).join('\n'), /drifted vendored file: AGENTS\.md/);
  });

  it('fails on missing markers, undeclared markers, and nesting', () => {
    writeStd('agents-md/universal-rules.md', 'canonical\n');
    writeConfig(
      baseConfig({
        files: [],
        agentsMd: { file: 'AGENTS.md', fragments: ['universal-rules'] },
      }),
    );

    writeConsumer('AGENTS.md', '# No markers here\n');
    assert.throws(
      () => apply(root),
      /missing marker block for fragment "universal-rules"/,
    );

    writeConsumer(
      'AGENTS.md',
      '<!-- dev-standards:begin universal-rules -->\nx\n<!-- dev-standards:end universal-rules -->\n<!-- dev-standards:begin mystery -->\ny\n<!-- dev-standards:end mystery -->\n',
    );
    assert.throws(() => apply(root), /not declared in agentsMd\.fragments/);

    writeConsumer(
      'AGENTS.md',
      '<!-- dev-standards:begin universal-rules -->\n<!-- dev-standards:begin universal-rules -->\nx\n<!-- dev-standards:end universal-rules -->\n<!-- dev-standards:end universal-rules -->\n',
    );
    assert.throws(() => apply(root), /duplicate begin marker/);
  });
});

describe('renderAgentsMd', () => {
  it('leaves undeclared marker-free content untouched', () => {
    const config = { agentsMd: { file: 'AGENTS.md', fragments: [] } };
    const out = renderAgentsMd(
      '# Plain\n',
      config,
      path.join(root, '.standards'),
    );
    assert.equal(out, '# Plain\n');
  });
});
