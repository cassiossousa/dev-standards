// Dogfood: the proof gates must pass on dev-standards itself. This repo is
// tested by its own scripts - if anyone adds a .regression-gate-allowlist
// entry or gateConfig exemption here without satisfying its category proof,
// npm test fails. Today the surfaces are empty, so the gates prove the
// clean state; the value is that the exemption channels stay honest.
import assert from 'node:assert/strict';
import test from 'node:test';
import { runRepoScript } from './spec-helpers.mjs';

const PROOF_GATES = [
  'scripts/check-regression-allowlist.mjs',
  'scripts/check-gate-exemptions.mjs',
  'scripts/check-dependency-versions.mjs',
];

for (const gate of PROOF_GATES) {
  test(`${gate} proves this repo's own exemptions`, () => {
    const result = runRepoScript(gate);
    assert.equal(
      result.status,
      0,
      `${gate} failed on dev-standards itself:\n${result.stderr}${result.stdout}`,
    );
  });
}
