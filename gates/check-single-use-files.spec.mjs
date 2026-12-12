// Tests for scripts/check-single-use-files.mjs - run with
// `node --test scripts/check-single-use-files.spec.mjs`. The gate shells
// out to git for added-file detection, so fixtures are real repos:
// base files are committed, "new" files are left untracked (ls-files
// --others) which the gate treats as added.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  commitAll,
  expectGateFail,
  expectGateOk,
  runScript,
  withGitRepo,
  writeTree,
} from './spec-helpers.mjs';

const GATE = 'scripts/check-single-use-files.mjs';

function runOnRepo(baseFiles, addedFiles, args = []) {
  return withGitRepo('single-use-', baseFiles, (dir) => {
    commitAll(dir, 'base');
    writeTree(dir, addedFiles);
    return runScript(dir, GATE, args);
  });
}

const HELPER = 'apps/demo/src/jobHelpers.ts';
const helperSrc = 'export const slug = (s: string) => s.trim();\n';

test('pass: clean tree with no added files', () => {
  const result = runOnRepo(
    { 'apps/demo/src/feature.ts': 'export const x = 1;\n' },
    {},
  );
  expectGateOk(result);
});

test('falsification: new helper file with a single consumer fails', () => {
  const result = runOnRepo(
    {},
    {
      [HELPER]: helperSrc,
      'apps/demo/src/consumer.ts':
        "import { slug } from './jobHelpers';\nconsole.log(slug(' a '));\n",
    },
  );
  expectGateFail(result, /jobHelpers\.ts \(only 1 consumer/);
});

test('falsification: new helper file with zero consumers fails', () => {
  const result = runOnRepo({}, { [HELPER]: helperSrc });
  expectGateFail(result, /jobHelpers\.ts \(no consumers/);
});

test('pass: new helper file with two consumers', () => {
  const result = runOnRepo(
    {},
    {
      [HELPER]: helperSrc,
      'apps/demo/src/a.ts':
        "import { slug } from './jobHelpers';\nconsole.log(slug('a'));",
      'apps/demo/src/b.ts':
        "import { slug } from './jobHelpers';\nconsole.log(slug('b'));",
    },
  );
  expectGateOk(result);
});

test('pass: new non-helper file with a single consumer', () => {
  const result = runOnRepo(
    {},
    {
      'apps/demo/src/UserCard.tsx':
        'export function UserCard() { return null; }\n',
      'apps/demo/src/page.tsx':
        "import { UserCard } from './UserCard';\nconsole.log(UserCard);\n",
    },
  );
  expectGateOk(result);
});

test('pass: consumers reached through a re-export barrel count', () => {
  const result = runOnRepo(
    {},
    {
      [HELPER]: helperSrc,
      'apps/demo/src/barrel.ts': "export { slug } from './jobHelpers';\n",
      'apps/demo/src/a.ts':
        "import { slug } from './barrel';\nconsole.log(slug('a'));",
      'apps/demo/src/b.ts':
        "import { slug } from './barrel';\nconsole.log(slug('b'));",
    },
  );
  expectGateOk(result);
});

test('falsification: barrel with a single real consumer still fails', () => {
  const result = runOnRepo(
    {},
    {
      [HELPER]: helperSrc,
      'apps/demo/src/barrel.ts': "export { slug } from './jobHelpers';\n",
      'apps/demo/src/a.ts':
        "import { slug } from './barrel';\nconsole.log(slug('a'));",
    },
  );
  expectGateFail(result, /jobHelpers\.ts/);
});

test('pass: namespace import counts as a consumer', () => {
  const result = runOnRepo(
    {},
    {
      [HELPER]: helperSrc,
      'apps/demo/src/a.ts':
        "import * as h from './jobHelpers';\nconsole.log(h.slug);",
      'apps/demo/src/b.ts':
        "import { slug } from './jobHelpers';\nconsole.log(slug);",
    },
  );
  expectGateOk(result);
});

test('pass: pre-existing single-use helper is not newly added', () => {
  const result = runOnRepo(
    {
      [HELPER]: helperSrc,
      'apps/demo/src/consumer.ts':
        "import { slug } from './jobHelpers';\nconsole.log(slug('a'));\n",
    },
    {},
  );
  expectGateOk(result);
});

test('pass: helper under a test-scope segment is excluded', () => {
  const result = runOnRepo(
    {},
    {
      'apps/demo/src/testkit/jobHelpers.ts': helperSrc,
      'apps/demo/src/a.spec.ts':
        "import { slug } from './testkit/jobHelpers';\nconsole.log(slug);",
    },
  );
  expectGateOk(result);
});

test('pass: files under a helper-named directory are targets too', () => {
  const result = runOnRepo(
    {},
    {
      'apps/demo/src/utils/date.ts': 'export const day = () => 1;\n',
      'apps/demo/src/consumer.ts':
        "import { day } from './utils/date';\nconsole.log(day);\n",
    },
  );
  expectGateFail(result, /utils\/date\.ts/);
});

test('pass: singleUseFiles.allow exempts a reviewed file', () => {
  const result = runOnRepo(
    {
      'standards.config.json': JSON.stringify({
        gateConfig: {
          singleUseFiles: { allow: ['apps/demo/src/jobHelpers.ts'] },
        },
      }),
    },
    {
      [HELPER]: helperSrc,
      'apps/demo/src/consumer.ts':
        "import { slug } from './jobHelpers';\nconsole.log(slug);",
    },
  );
  expectGateOk(result);
});

test('reportOnly config prints violations but exits 0', () => {
  const result = runOnRepo(
    {
      'standards.config.json': JSON.stringify({
        gateConfig: { singleUseFiles: { reportOnly: true } },
      }),
    },
    {
      [HELPER]: helperSrc,
      'apps/demo/src/consumer.ts':
        "import { slug } from './jobHelpers';\nconsole.log(slug);",
    },
  );
  expectGateOk(result);
  assert.match(result.stdout + result.stderr, /jobHelpers\.ts/);
});

test('custom namePattern replaces the default helper heuristic', () => {
  const result = runOnRepo(
    {
      'standards.config.json': JSON.stringify({
        gateConfig: { singleUseFiles: { namePattern: 'zzz-never-matches' } },
      }),
    },
    {
      [HELPER]: helperSrc,
      'apps/demo/src/consumer.ts':
        "import { slug } from './jobHelpers';\nconsole.log(slug);",
    },
  );
  // 'zzz-never-matches' does not match jobHelpers.ts, so the default
  // helper suffix heuristic no longer applies and the file is not a
  // target even with a single consumer.
  expectGateOk(result);
});
