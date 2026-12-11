// Tests for check-gate-profiles.mjs: profile coverage of gates files,
// extends-chain resolution, directory-prefix mappings, and exemptions.
import assert from 'node:assert/strict';
import test from 'node:test';
import { unmappedGateFiles } from './check-gate-profiles.mjs';
import {
  expectGateFail,
  expectGateOk,
  makeTmpRoot,
  runScript,
} from './spec-helpers.mjs';

const SCRIPT = 'scripts/check-gate-profiles.mjs';

function fixture(files) {
  return makeTmpRoot('gate-profiles-', files);
}

const PROFILES = JSON.stringify({
  version: 1,
  profiles: {
    minimal: [{ from: 'gates/a.mjs', to: 'scripts/a.mjs' }],
    standard: {
      extends: 'minimal',
      files: [{ from: 'gates/sub/', to: 'scripts/sub/' }],
    },
  },
});

test('passes when every gates file is mapped or exempt', () => {
  const root = fixture({
    'sync/profiles.json': PROFILES,
    'gates/a.mjs': 'export {};\n',
    'gates/sub/b.mjs': 'export {};\n',
  });
  assert.deepEqual(unmappedGateFiles(root), []);
});

test('falsification: unmapped gates file is reported', () => {
  const root = fixture({
    'sync/profiles.json': PROFILES,
    'gates/a.mjs': 'export {};\n',
    'gates/orphan.mjs': 'export {};\n',
  });
  assert.deepEqual(unmappedGateFiles(root), ['gates/orphan.mjs']);
});

test('extends chains and directory prefixes both count as coverage', () => {
  const root = fixture({
    'sync/profiles.json': PROFILES,
    'gates/sub/deep/c.mjs': 'export {};\n',
    'gates/a.mjs': 'export {};\n',
  });
  assert.deepEqual(unmappedGateFiles(root), []);
});

test('gateProfiles.exempt covers intentionally dev-only files', () => {
  const root = fixture({
    'sync/profiles.json': PROFILES,
    'standards.config.json': JSON.stringify({
      gateConfig: { gateProfiles: { exempt: ['gates/dev-only.mjs'] } },
    }),
    'gates/dev-only.mjs': 'export {};\n',
  });
  assert.deepEqual(unmappedGateFiles(root), []);
});

test('missing profiles.json fails closed and reports all files', () => {
  const root = fixture({ 'gates/lonely.mjs': 'export {};\n' });
  assert.deepEqual(unmappedGateFiles(root), ['gates/lonely.mjs']);
});

test('CLI fails on an unmapped file and passes on a covered tree', () => {
  const bad = fixture({
    'sync/profiles.json': PROFILES,
    'gates/a.mjs': 'export {};\n',
    'gates/orphan.mjs': 'export {};\n',
  });
  expectGateFail(runScript(bad, SCRIPT), /orphan\.mjs/);
  const good = fixture({
    'sync/profiles.json': PROFILES,
    'gates/a.mjs': 'export {};\n',
  });
  expectGateOk(runScript(good, SCRIPT));
});

test('dogfood: the real gates tree is fully covered by profiles', () => {
  // Runs against the repo root - exemptions for dev-only files live in
  // standards.config.json gateConfig.gateProfiles.exempt.
  const result = runScript(process.cwd(), SCRIPT);
  expectGateOk(result);
});
