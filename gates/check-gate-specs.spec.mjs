// Tests for gates/check-gate-specs.mjs - run with
// `node --test gates/check-gate-specs.spec.mjs`.
import assert from 'node:assert/strict';
import test from 'node:test';
import { missingGateSpecs } from './check-gate-specs.mjs';
import { expectGateFail, makeTmpRoot, runScript } from './spec-helpers.mjs';

const SCRIPT = 'gates/check-gate-specs.mjs';

test('passes when every gate script carries a co-located spec', () => {
  const root = makeTmpRoot('gate-specs-ok-', {
    'scripts/check-alpha.mjs': '',
    'scripts/check-alpha.spec.mjs': '',
    'scripts/audit-beta.mjs': '',
    'scripts/audit-beta.spec.mjs': '',
    'scripts/helper.mjs': '',
    'scripts/not-a-gate.txt': '',
  });
  assert.deepEqual(missingGateSpecs(root), []);
  const ok = runScript(root, SCRIPT);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /All gate scripts/);
});

test('falsification: a check-* script without a spec is reported', () => {
  const root = makeTmpRoot('gate-specs-bad-', {
    'scripts/check-alpha.mjs': '',
    'scripts/check-alpha.spec.mjs': '',
    'scripts/check-naked.mjs': '',
  });
  assert.deepEqual(missingGateSpecs(root), ['scripts/check-naked.mjs']);
  expectGateFail(runScript(root, SCRIPT), /check-naked\.mjs/);
});

test('nested gate dirs are scanned; spec files themselves are ignored', () => {
  const root = makeTmpRoot('gate-specs-nested-', {
    'scripts/i18n/check-deep.mjs': '',
    'scripts/i18n/check-deep.spec.mjs': '',
    'scripts/i18n/check-orphan.mjs': '',
  });
  assert.deepEqual(missingGateSpecs(root), ['scripts/i18n/check-orphan.mjs']);
});

test('gateSpecs.exempt basenames and paths silence known exceptions', () => {
  const root = makeTmpRoot('gate-specs-exempt-', {
    'standards.config.json': JSON.stringify({
      gateConfig: {
        gateSpecs: { exempt: ['check-legacy.mjs', 'scripts/check-manual.mjs'] },
      },
    }),
    'scripts/check-legacy.mjs': '',
    'scripts/check-manual.mjs': '',
    'scripts/check-other.mjs': '',
  });
  assert.deepEqual(missingGateSpecs(root), ['scripts/check-other.mjs']);
});

test('gateSpecs.scanDirs overrides the scripts/gates auto-detection', () => {
  const root = makeTmpRoot('gate-specs-scandir-', {
    'standards.config.json': JSON.stringify({
      gateConfig: { gateSpecs: { scanDirs: ['tools'] } },
    }),
    'scripts/check-ignored.mjs': '',
    'tools/check-scanned.mjs': '',
  });
  assert.deepEqual(missingGateSpecs(root), ['tools/check-scanned.mjs']);
});

test('dogfood: the real gates/ tree has no missing specs', () => {
  // Runs against the dev-standards checkout itself (resolveRootArg falls
  // back to ROOT when no --root flag is present) - proves the gate passes
  // on the repo it ships in.
  assert.deepEqual(missingGateSpecs(undefined), []);
});
