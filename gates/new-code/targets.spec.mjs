// Tests for new-code/targets.mjs coverage-target classification - run with
// `node --test gates/new-code/targets.spec.mjs`.
import assert from 'node:assert/strict';
import test from 'node:test';
import { makeTmpRoot } from '../spec-helpers.mjs';
import {
  isPureReexportBarrel,
  isPureTypeModule,
  isTargetFile,
  isTargetFileCore,
} from './targets.mjs';

const EXPORT_X = 'export const x = 1;\n';

test('target classification: src, scripts, and exemptions', () => {
  const root = makeTmpRoot('nt-classify-', {
    'packages/demo/index.ts':
      "export { a } from './a';\nexport type { B } from './b';\n",
    'packages/demo/logic.ts': EXPORT_X,
  });
  assert.equal(isTargetFile('apps/x/src/foo/bar.ts', root), true);
  assert.equal(isTargetFile('apps/x/src/foo/bar.spec.ts', root), false);
  assert.equal(isTargetFile('apps/x/src/foo/bar.d.ts', root), false);
  assert.equal(isTargetFile('apps/x/e2e/foo.ts', root), false);
  assert.equal(isTargetFile('apps/x/src/vite.config.ts', root), false);
  assert.equal(isTargetFile('scripts/check-x.mjs', root), true);
  assert.equal(isTargetFile('scripts/check-x.spec.mjs', root), false);
  assert.equal(isTargetFile('packages/demo/logic.ts', root), true);
  // Pure re-export barrels are exempt; modules with real code are not.
  assert.equal(isTargetFile('packages/demo/index.ts', root), false);
  assert.equal(isPureReexportBarrel(`${root}/packages/demo/index.ts`), true);
  assert.equal(isPureReexportBarrel(`${root}/packages/demo/logic.ts`), false);
});

test('standards-sync managed files are not targets', () => {
  const root = makeTmpRoot('nt-vendored-', {
    '.standards-sync.json': JSON.stringify({
      version: 1,
      files: {
        'scripts/check-x.mjs': 'a'.repeat(64),
        'apps/x/src/vendored.ts': 'b'.repeat(64),
      },
    }),
    'scripts/check-x.mjs': EXPORT_X,
    'apps/x/src/vendored.ts': EXPORT_X,
  });
  assert.equal(isTargetFile('scripts/check-x.mjs', root), false);
  assert.equal(isTargetFile('apps/x/src/vendored.ts', root), false);
  assert.equal(isTargetFileCore('scripts/check-x.mjs', root), false);
  // Consumer-owned files beside them still classify normally.
  assert.equal(isTargetFile('scripts/check-y.mjs', root), true);
  assert.equal(isTargetFile('apps/x/src/own.ts', root), true);
});

test('missing or malformed lockfile exempts nothing', () => {
  const root = makeTmpRoot('nt-nolock-', {
    '.standards-sync.json': '{not json',
  });
  assert.equal(isTargetFile('scripts/check-x.mjs', root), true);
});

test('isPureTypeModule accepts import type and rejects value imports', () => {
  const root = makeTmpRoot('nt-puretype-', {
    'types/a.ts': 'export const a = 1;\n',
    'types/mixed.ts':
      "import type { A } from './a';\nexport interface B {\n  x: string;\n}\n",
    'types/value.ts':
      "import { a } from './a';\nexport interface B {\n  x: string;\n}\nexport const use = a;\n",
  });
  assert.equal(isPureTypeModule(`${root}/types/mixed.ts`), true);
  assert.equal(isPureTypeModule(`${root}/types/value.ts`), false);
});
