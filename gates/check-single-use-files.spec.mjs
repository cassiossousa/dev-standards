// Tests for scripts/check-single-use-files.mjs - run with
// `node --test scripts/check-single-use-files.spec.mjs`. Repo-wide gate:
// every helper-named module in scope must have >= 2 consumer files,
// regardless of whether the file is new in the current diff.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  expectGateFail,
  expectGateOk,
  runGateOnTree,
} from './spec-helpers.mjs';

const SCRIPT = 'scripts/check-single-use-files.mjs';

const runGate = (files, args) =>
  runGateOnTree('single-use-', SCRIPT, files, args);

const HELPER = 'apps/demo/src/jobHelpers.ts';
const helperSrc = 'export const slug = (s: string) => s.trim();\n';

test('pass: clean tree with no helper files', () => {
  const result = runGate({
    'apps/demo/src/feature.ts': 'export const x = 1;\n',
  });
  expectGateOk(result);
});

test('falsification: helper file with a single consumer fails', () => {
  const result = runGate({
    [HELPER]: helperSrc,
    'apps/demo/src/consumer.ts':
      "import { slug } from './jobHelpers';\nconsole.log(slug(' a '));\n",
  });
  expectGateFail(result, /jobHelpers\.ts \(only 1 consumer/);
});

test('falsification: helper file with zero consumers fails', () => {
  const result = runGate({ [HELPER]: helperSrc });
  expectGateFail(result, /jobHelpers\.ts \(no consumers/);
});

test('pass: helper file with two consumers', () => {
  const result = runGate({
    [HELPER]: helperSrc,
    'apps/demo/src/a.ts':
      "import { slug } from './jobHelpers';\nconsole.log(slug('a'));",
    'apps/demo/src/b.ts':
      "import { slug } from './jobHelpers';\nconsole.log(slug('b'));",
  });
  expectGateOk(result);
});

test('pass: non-helper file with a single consumer outside symbolScope', () => {
  const result = runGate({
    'standards.config.json': JSON.stringify({
      gateConfig: { singleUseFiles: { symbolScope: ['scripts'] } },
    }),
    'apps/demo/src/UserCard.tsx':
      'export function UserCard() { return null; }\n',
    'apps/demo/src/page.tsx':
      "import { UserCard } from './UserCard';\nconsole.log(UserCard);\n",
  });
  expectGateOk(result);
});

test('pass: consumers reached through a re-export barrel count', () => {
  const result = runGate({
    [HELPER]: helperSrc,
    'apps/demo/src/barrel.ts': "export { slug } from './jobHelpers';\n",
    'apps/demo/src/a.ts':
      "import { slug } from './barrel';\nconsole.log(slug('a'));",
    'apps/demo/src/b.ts':
      "import { slug } from './barrel';\nconsole.log(slug('b'));",
  });
  expectGateOk(result);
});

test('falsification: barrel with a single real consumer still fails', () => {
  const result = runGate({
    [HELPER]: helperSrc,
    'apps/demo/src/barrel.ts': "export { slug } from './jobHelpers';\n",
    'apps/demo/src/a.ts':
      "import { slug } from './barrel';\nconsole.log(slug('a'));",
  });
  expectGateFail(result, /jobHelpers\.ts/);
});

test('pass: namespace import counts as a consumer', () => {
  const result = runGate({
    [HELPER]: helperSrc,
    'apps/demo/src/a.ts':
      "import * as h from './jobHelpers';\nconsole.log(h.slug);",
    'apps/demo/src/b.ts':
      "import { slug } from './jobHelpers';\nconsole.log(slug);",
  });
  expectGateOk(result);
});

test('falsification: pre-existing single-use helper fails too', () => {
  // Repo-wide semantics: the gate does not care whether the file is new.
  const result = runGate({
    [HELPER]: helperSrc,
    'apps/demo/src/consumer.ts':
      "import { slug } from './jobHelpers';\nconsole.log(slug('a'));\n",
    'apps/demo/src/other.ts': 'export const y = 2;\n',
  });
  expectGateFail(result, /jobHelpers\.ts/);
});

test('pass: helper under a test-scope segment is excluded', () => {
  const result = runGate({
    'apps/demo/src/testkit/jobHelpers.ts': helperSrc,
    'apps/demo/src/a.spec.ts':
      "import { slug } from './testkit/jobHelpers';\nconsole.log(slug);",
  });
  expectGateOk(result);
});

test('falsification: files under a helper-named directory are targets', () => {
  const result = runGate({
    'apps/demo/src/utils/date.ts': 'export const day = () => 1;\n',
    'apps/demo/src/consumer.ts':
      "import { day } from './utils/date';\nconsole.log(day);\n",
  });
  expectGateFail(result, /utils\/date\.ts/);
});

test('pass: singleUseFiles.allow exempts a reviewed file', () => {
  const result = runGate({
    'standards.config.json': JSON.stringify({
      gateConfig: {
        singleUseFiles: { allow: ['apps/demo/src/jobHelpers.ts'] },
      },
    }),
    [HELPER]: helperSrc,
    'apps/demo/src/consumer.ts':
      "import { slug } from './jobHelpers';\nconsole.log(slug);",
  });
  expectGateOk(result);
});

test('reportOnly config prints violations but exits 0', () => {
  const result = runGate({
    'standards.config.json': JSON.stringify({
      gateConfig: { singleUseFiles: { reportOnly: true } },
    }),
    [HELPER]: helperSrc,
    'apps/demo/src/consumer.ts':
      "import { slug } from './jobHelpers';\nconsole.log(slug);",
  });
  expectGateOk(result);
  assert.match(result.stdout + result.stderr, /jobHelpers\.ts/);
});

test('custom namePattern replaces the default helper heuristic', () => {
  const result = runGate({
    'standards.config.json': JSON.stringify({
      gateConfig: {
        singleUseFiles: {
          namePattern: 'zzz-never-matches',
          symbolScope: ['scripts'],
        },
      },
    }),
    [HELPER]: helperSrc,
    'apps/demo/src/consumer.ts':
      "import { slug } from './jobHelpers';\nconsole.log(slug);",
  });
  // 'zzz-never-matches' does not match jobHelpers.ts, so the default
  // helper suffix heuristic no longer applies and the file is not a
  // target even with a single consumer.
  expectGateOk(result);
});

test('falsification: scopeDirs makes .mjs helper files targets', () => {
  const result = runGate({
    'standards.config.json': JSON.stringify({
      gateConfig: { singleUseFiles: { scopeDirs: ['scripts'] } },
    }),
    'scripts/jobHelpers.mjs': 'export const slug = (s) => s.trim();\n',
    'scripts/consumer.mjs':
      "import { slug } from './jobHelpers.mjs';\nconsole.log(slug(' a '));\n",
  });
  expectGateFail(result, /jobHelpers\.mjs \(only 1 consumer/);
});

test('pass: .mjs consumers count toward the two-consumer minimum', () => {
  const result = runGate({
    'standards.config.json': JSON.stringify({
      gateConfig: { singleUseFiles: { scopeDirs: ['scripts'] } },
    }),
    'scripts/jobHelpers.mjs': 'export const slug = (s) => s.trim();\n',
    'scripts/a.mjs':
      "import { slug } from './jobHelpers.mjs';\nconsole.log(slug('a'));",
    'scripts/b.mjs':
      "import { slug } from './jobHelpers.mjs';\nconsole.log(slug('b'));",
  });
  expectGateOk(result);
});

test('pass: helper-named .mjs outside scopeDirs is not a target', () => {
  const result = runGate({
    'standards.config.json': JSON.stringify({
      gateConfig: { singleUseFiles: { scopeDirs: ['scripts'] } },
    }),
    'tools/jobHelpers.mjs': 'export const slug = (s) => s.trim();\n',
    'tools/consumer.mjs':
      "import { slug } from './jobHelpers.mjs';\nconsole.log(slug('a'));\n",
  });
  expectGateOk(result);
});

test('falsification: dirNames match segments below a scopeDirs prefix', () => {
  const result = runGate({
    'standards.config.json': JSON.stringify({
      gateConfig: { singleUseFiles: { scopeDirs: ['scripts'] } },
    }),
    'scripts/lib/utils/dateHelpers.mjs': 'export const day = () => 1;\n',
    'scripts/consumer.mjs':
      "import { day } from './lib/utils/dateHelpers.mjs';\nconsole.log(day);\n",
  });
  expectGateFail(result, /dateHelpers\.mjs/);
});

test('falsification: .js helper inside apps src scope is a target', () => {
  const result = runGate({
    'apps/demo/src/jobHelpers.js': 'export const slug = (s) => s.trim();\n',
    'apps/demo/src/consumer.ts':
      "import { slug } from './jobHelpers.js';\nconsole.log(slug('a'));\n",
  });
  expectGateFail(result, /jobHelpers\.js \(only 1 consumer/);
});

// ---------- R2: single-consumer symbols + type-only consumer split ----------

test('falsification: R2 flags a value export with one production consumer', () => {
  const result = runGate({
    'apps/demo/src/thing.ts':
      'export function helper(x: number) { return x + 1; }\n',
    'apps/demo/src/consumer.ts':
      "import { helper } from './thing';\nconsole.log(helper(1));\n",
  });
  expectGateFail(
    result,
    /thing\.ts::helper \(consumer: apps\/demo\/src\/consumer\.ts\)/,
  );
});

test('pass: R2 ignores exports with two production consumers', () => {
  const result = runGate({
    'apps/demo/src/thing.ts':
      'export function helper(x: number) { return x + 1; }\n',
    'apps/demo/src/a.ts':
      "import { helper } from './thing';\nconsole.log(helper(1));\n",
    'apps/demo/src/b.ts':
      "import { helper } from './thing';\nconsole.log(helper(2));\n",
  });
  expectGateOk(result);
});

test('pass: R2 ignores type-only exports', () => {
  const result = runGate({
    'apps/demo/src/thing.ts':
      'export interface Shape { x: number }\nexport type Alias = string;\n',
    'apps/demo/src/consumer.ts':
      "import type { Shape } from './thing';\nconst s: Shape = { x: 1 };\nconsole.log(s);\n",
  });
  expectGateOk(result);
});

test('pass: R2 ignores symbols whose only consumers are specs', () => {
  const result = runGate({
    'apps/demo/src/thing.ts':
      'export function helper(x: number) { return x + 1; }\n',
    'apps/demo/src/thing.spec.ts':
      "import { helper } from './thing';\nconsole.log(helper(1));\n",
  });
  expectGateOk(result);
});

test('falsification: type-only imports do not satisfy R1 for a value module', () => {
  const result = runGate({
    [HELPER]:
      'export function slug(s: string) { return s.trim(); }\nexport interface Opts { flag: boolean }\n',
    'apps/demo/src/a.ts':
      "import type { Opts } from './jobHelpers';\nconst o: Opts = { flag: true };\nconsole.log(o);\n",
    'apps/demo/src/b.ts':
      "import type { Opts } from './jobHelpers';\nconst o: Opts = { flag: false };\nconsole.log(o);\n",
    'apps/demo/src/c.ts':
      "import { slug } from './jobHelpers';\nconsole.log(slug('a'));\n",
  });
  // slug has exactly one value consumer -> R1 fails AND R2 flags slug.
  expectGateFail(result, /jobHelpers\.ts \(only 1 consumer/);
  expectGateFail(result, /jobHelpers\.ts::slug/);
});

test('pass: pure type module counts type consumers for R1', () => {
  const result = runGate({
    [HELPER]: 'export interface Opts { flag: boolean }\n',
    'apps/demo/src/a.ts':
      "import type { Opts } from './jobHelpers';\nconst o: Opts = { flag: true };\nconsole.log(o);\n",
    'apps/demo/src/b.ts':
      "import type { Opts } from './jobHelpers';\nconst o: Opts = { flag: false };\nconsole.log(o);\n",
  });
  expectGateOk(result);
});

test('falsification: R2 skips pass-through re-export barrels', () => {
  const result = runGate({
    'apps/demo/src/impl.ts':
      'export function helper(x: number) { return x + 1; }\n',
    'apps/demo/src/barrel.ts': "export { helper } from './impl';\n",
    'apps/demo/src/consumer.ts':
      "import { helper } from './barrel';\nconsole.log(helper(1));\n",
  });
  // impl::helper has one production consumer -> flagged once, on impl.
  expectGateFail(result, /impl\.ts::helper/);
  const out = result.stdout + result.stderr;
  assert.ok(!out.includes('barrel.ts::helper'), 'barrel must not be flagged');
});

test('falsification: R2 skips import-then-export pass-throughs', () => {
  const result = runGate({
    'apps/demo/src/impl.ts':
      'export function helper(x: number) { return x + 1; }\n',
    'apps/demo/src/barrel.ts':
      "import { helper } from './impl';\nexport { helper };\n",
    'apps/demo/src/consumer.ts':
      "import { helper } from './barrel';\nconsole.log(helper(1));\n",
  });
  const out = result.stdout + result.stderr;
  assert.ok(!out.includes('barrel.ts::helper'), 'barrel must not be flagged');
  assert.ok(out.includes('impl.ts::helper'), 'impl should be flagged');
});

test('pass: R2 ignores a single-use component export in .tsx', () => {
  const result = runGate({
    'apps/demo/src/FeatureCard.tsx':
      'export function FeatureCard() { return null; }\n',
    'apps/demo/src/consumer.tsx':
      "import { FeatureCard } from './FeatureCard';\nconsole.log(FeatureCard);\n",
  });
  expectGateOk(result);
});

test('pass: R2 ignores a single-use hook export', () => {
  const result = runGate({
    'apps/demo/src/thing.ts': 'export function useThing() { return 1; }\n',
    'apps/demo/src/consumer.ts':
      "import { useThing } from './thing';\nconsole.log(useThing());\n",
  });
  expectGateOk(result);
});

test('falsification: R2 still flags a PascalCase export in .ts', () => {
  const result = runGate({
    'apps/demo/src/thing.ts': 'export class Thing { x = 1; }\n',
    'apps/demo/src/consumer.ts':
      "import { Thing } from './thing';\nconsole.log(new Thing());\n",
  });
  expectGateFail(result, /thing\.ts::Thing/);
});

test('pass: R2 ignores a single-consumer export in a shared module', () => {
  const result = runGate({
    'apps/demo/src/thing.ts':
      'export function solo(x: number) { return x + 1; }\n' +
      'export function duo(x: number) { return x + 2; }\n',
    'apps/demo/src/a.ts':
      "import { solo, duo } from './thing';\nconsole.log(solo(1), duo(1));\n",
    'apps/demo/src/b.ts':
      "import { duo } from './thing';\nconsole.log(duo(2));\n",
  });
  // thing.ts has two consumer files, so solo's single consumer is fine.
  expectGateOk(result);
});

test('falsification: R2 flags exports of a module with one consumer file', () => {
  const result = runGate({
    'apps/demo/src/thing.ts':
      'export function solo(x: number) { return x + 1; }\n' +
      'export function also(x: number) { return x + 2; }\n',
    'apps/demo/src/a.ts':
      "import { solo, also } from './thing';\nconsole.log(solo(1), also(1));\n",
  });
  expectGateFail(result, /thing\.ts::solo/);
  expectGateFail(result, /thing\.ts::also/);
});

test('pass: symbolExempt prefix removes a path from R2 scope', () => {
  const result = runGate({
    'standards.config.json': JSON.stringify({
      gateConfig: {
        singleUseFiles: { symbolExempt: ['apps/demo/src/entrypoints'] },
      },
    }),
    'apps/demo/src/entrypoints/boot.ts':
      'export function boot() { return 1; }\n',
    'apps/demo/src/consumer.ts':
      "import { boot } from './entrypoints/boot';\nconsole.log(boot());\n",
  });
  expectGateOk(result);
});

test('pass: symbolScope limits R2 to listed prefixes', () => {
  const result = runGate({
    'standards.config.json': JSON.stringify({
      gateConfig: { singleUseFiles: { symbolScope: ['scripts'] } },
    }),
    'apps/demo/src/thing.ts':
      'export function helper(x: number) { return x + 1; }\n',
    'apps/demo/src/consumer.ts':
      "import { helper } from './thing';\nconsole.log(helper(1));\n",
  });
  expectGateOk(result);
});

test('pass: symbolReportOnly prints R2 violations but exits 0', () => {
  const result = runGate({
    'standards.config.json': JSON.stringify({
      gateConfig: { singleUseFiles: { symbolReportOnly: true } },
    }),
    'apps/demo/src/thing.ts':
      'export function helper(x: number) { return x + 1; }\n',
    'apps/demo/src/consumer.ts':
      "import { helper } from './thing';\nconsole.log(helper(1));\n",
  });
  expectGateOk(result);
  assert.match(result.stderr, /thing\.ts::helper/);
});

test('falsification: symbolReportOnly does not soften R1 file violations', () => {
  const result = runGate({
    'standards.config.json': JSON.stringify({
      gateConfig: { singleUseFiles: { symbolReportOnly: true } },
    }),
    [HELPER]: helperSrc,
    'apps/demo/src/consumer.ts':
      "import { slug } from './jobHelpers';\nconsole.log(slug('a'));\n",
  });
  expectGateFail(result, /jobHelpers\.ts \(only 1 consumer/);
});
