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
  loadConfig,
  renderAgentsMd,
  safeRelPath,
} from './sync-standards.mjs';

let root;

function git(args) {
  const result = spawnSync('git', args, { encoding: 'utf8' });
  assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr}`);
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

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'sync-standards-'));
  mkdirSync(path.join(root, '.standards'), { recursive: true });
  git(['init', '-q', path.join(root, '.standards')]);
  git(['-C', path.join(root, '.standards'), '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '--allow-empty', '-qm', 'init']);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('safeRelPath', () => {
  it('accepts normal relative paths', () => {
    assert.equal(safeRelPath('scripts/check-foo.mjs', 'to'), 'scripts/check-foo.mjs');
    assert.equal(safeRelPath('agents/skills/x/', 'to'), 'agents/skills/x');
  });

  it('rejects traversal, absolute, and dot paths', () => {
    for (const bad of ['../escape', 'a/../../b', '/abs/path', 'C:\\win', '.', '']) {
      assert.throws(() => safeRelPath(bad, 'to'), /must be|non-empty/, `expected rejection for ${JSON.stringify(bad)}`);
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
    writeConfig(baseConfig({ files: [{ from: 'a.mjs', to: '.standards/a.mjs' }] }));
    assert.throws(() => loadConfig(root), /must not write inside the submodule/);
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
    assert.equal(readConsumer('scripts/check-foo.mjs'), 'export const x = 1;\n');
    assert.equal(readConsumer('scripts/lib/helper.mjs'), 'export const y = 2;\n');
    const lockfile = JSON.parse(readConsumer('.standards-sync.json'));
    assert.equal(lockfile.version, 1);
    assert.ok(lockfile.submoduleSha);
    assert.deepEqual(Object.keys(lockfile.files).sort(), ['scripts/check-foo.mjs', 'scripts/lib/helper.mjs']);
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
    writeStd('gates/check-foo.mjs', 'export const x = 1;\r\nexport const y = 2;\r\n');
    writeConfig(baseConfig());
    apply(root);
    assert.equal(readConsumer('scripts/check-foo.mjs'), 'export const x = 1;\nexport const y = 2;\n');
    // A formatter or autocrlf checkout flipping EOL must not register as drift.
    writeConsumer('scripts/check-foo.mjs', 'export const x = 1;\r\nexport const y = 2;\r\n');
    assert.deepEqual(check(root), []);
  });

  it('detects drifted, missing, and orphaned vendored files', () => {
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
    apply(root);
    writeConsumer('scripts/check-foo.mjs', 'export const x = 999;\n');
    rmSync(path.join(root, 'scripts', 'check-bar.mjs'));
    const problems = check(root).join('\n');
    assert.match(problems, /drifted vendored file: scripts\/check-foo\.mjs/);
    assert.match(problems, /missing vendored file: scripts\/check-bar\.mjs/);

    writeConfig(baseConfig());
    const orphanProblems = check(root).join('\n');
    assert.match(orphanProblems, /orphaned vendored file .*scripts\/check-bar\.mjs/);
    assert.match(orphanProblems, /apply --prune/);
  });

  it('prunes orphans only with --prune', () => {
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
    apply(root);
    writeConfig(baseConfig());
    apply(root);
    assert.equal(existsSync(path.join(root, 'scripts', 'check-bar.mjs')), true);
    apply(root, { prune: true });
    assert.equal(existsSync(path.join(root, 'scripts', 'check-bar.mjs')), false);
    assert.deepEqual(check(root), []);
  });

  it('detects submodule pin drift', () => {
    writeStd('gates/check-foo.mjs', 'export const x = 1;\n');
    writeConfig(baseConfig());
    apply(root);
    writeStd('gates/check-foo.mjs', 'export const x = 2;\n');
    git(['-C', path.join(root, '.standards'), 'add', '-A']);
    git(['-C', path.join(root, '.standards'), '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'bump']);
    const problems = check(root).join('\n');
    assert.match(problems, /submodule pin drift/);
  });

  it('fails when the mapping source does not exist', () => {
    writeConfig(baseConfig());
    assert.throws(() => apply(root), /mapping source not found/);
  });
});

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
    writeStd('agents-md/universal-rules.md', '# Canonical rules\n\nDo the thing.\n');
    writeConsumer('AGENTS.md', agents);
    writeConfig(baseConfig({ files: [], agentsMd: { file: 'AGENTS.md', fragments: ['universal-rules'] } }));
    apply(root);
    const rendered = readConsumer('AGENTS.md');
    assert.match(rendered, /begin universal-rules -->\n# Canonical rules\n\nDo the thing\.\n<!-- dev-standards:end universal-rules -->/);
    assert.match(rendered, /repo-specific tail/);
    assert.deepEqual(check(root), []);
  });

  it('detects drift inside a marked block', () => {
    writeStd('agents-md/universal-rules.md', 'canonical\n');
    writeConsumer('AGENTS.md', agents);
    writeConfig(baseConfig({ files: [], agentsMd: { file: 'AGENTS.md', fragments: ['universal-rules'] } }));
    apply(root);
    writeConsumer(
      'AGENTS.md',
      readConsumer('AGENTS.md').replace('canonical', 'tampered'),
    );
    assert.match(check(root).join('\n'), /drifted vendored file: AGENTS\.md/);
  });

  it('fails on missing markers, undeclared markers, and nesting', () => {
    writeStd('agents-md/universal-rules.md', 'canonical\n');
    writeConfig(baseConfig({ files: [], agentsMd: { file: 'AGENTS.md', fragments: ['universal-rules'] } }));

    writeConsumer('AGENTS.md', '# No markers here\n');
    assert.throws(() => apply(root), /missing marker block for fragment "universal-rules"/);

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
    const out = renderAgentsMd('# Plain\n', config, path.join(root, '.standards'));
    assert.equal(out, '# Plain\n');
  });
});
