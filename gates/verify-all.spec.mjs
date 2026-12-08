// Tests for scripts/verify-all.mjs - run with
// `node --test scripts/verify-all.spec.mjs`.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  forwardedScriptFlags,
  liveProgress,
  npmScriptArgs,
  parseArgs,
  stepLabel,
  VERIFY_ALL_STEPS,
  VERIFY_PUSH_STEPS,
  VERIFY_SUITES,
} from './verify-all.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERIFY_ALL_SCRIPT = 'verify-all.mjs';
const SUITE_FLAG = '--suite';
const PUSH_SUITE = 'push';
const KEEP_GOING_FLAG = '--keep-going';
const PARALLEL_FLAG = '--parallel';
const CHECK_FAST = 'check-fast';
const CHECK_COVERAGE = 'check-coverage';
const CHECK_LINT = 'check-lint';
const WORKSPACE_FLAG = '--workspace';
const UI_WORKSPACE = '@career-hub/ui';

const pkgScripts = JSON.parse(
  readFileSync(path.join(ROOT, 'package.json'), 'utf8'),
).scripts;

// Suite contents come from the consumer's standards.config.json - dev-
// standards itself configures none, so suite-structure tests skip there.
const HAS_SUITES = 'all' in VERIFY_SUITES;
const suiteTest = HAS_SUITES ? test : test.skip;
const delegationTest =
  pkgScripts['verify-all'] === undefined ? test.skip : test;

function captureLogs(action) {
  const output = [];
  const originalLog = console.log;
  const originalError = console.error;
  console.log = (line) => output.push(line);
  console.error = (line) => output.push(line);
  try {
    action();
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
  return output.join('\n');
}

test('every suite step names a real package.json script', () => {
  // Drift falsification: if a step is renamed/removed in package.json this
  // fails - the runner would otherwise spawn `npm run <missing>` forever.
  for (const steps of Object.values(VERIFY_SUITES)) {
    const missing = steps.filter((s) => !(s.name in pkgScripts));
    assert.deepEqual(missing, []);
  }
});

delegationTest('verify:* npm scripts delegate to the runner', () => {
  assert.ok(pkgScripts['verify-all'].includes(VERIFY_ALL_SCRIPT));
  assert.ok(
    pkgScripts['verify-push'].includes(
      `${VERIFY_ALL_SCRIPT} --suite ${PUSH_SUITE}`,
    ),
  );
});

suiteTest(
  'parseArgs defaults to fail-fast, suite all, and accepts flags',
  () => {
    assert.deepEqual(parseArgs([]), {
      keepGoing: false,
      suite: 'all',
    });
    assert.deepEqual(parseArgs([KEEP_GOING_FLAG]), {
      keepGoing: true,
      suite: 'all',
    });
    assert.deepEqual(parseArgs([SUITE_FLAG, PUSH_SUITE, KEEP_GOING_FLAG]), {
      keepGoing: true,
      suite: 'push',
    });
    assert.deepEqual(parseArgs([KEEP_GOING_FLAG, PARALLEL_FLAG]), {
      keepGoing: true,
      suite: 'all',
      parallel: true,
    });
    assert.deepEqual(parseArgs([PARALLEL_FLAG]), {
      keepGoing: false,
      suite: 'all',
      parallel: true,
    });
  },
);

test('parseArgs rejects unknown arguments and suites', () => {
  assert.match(parseArgs(['--bogus']).error, /unknown argument/);
  assert.match(parseArgs([SUITE_FLAG, 'bogus']).error, /unknown suite/);
  assert.match(parseArgs([SUITE_FLAG]).error, /unknown suite/);
});

test('parallel flags cascade only to scripts that implement nested fan-out', () => {
  assert.deepEqual(
    npmScriptArgs(
      { name: CHECK_FAST, args: [] },
      { keepGoing: true, parallel: true },
    ),
    ['run', CHECK_FAST, '--', KEEP_GOING_FLAG, PARALLEL_FLAG],
  );
  assert.deepEqual(
    npmScriptArgs(
      {
        name: CHECK_COVERAGE,
        args: [WORKSPACE_FLAG, UI_WORKSPACE],
      },
      { keepGoing: true, parallel: true },
    ),
    ['run', CHECK_COVERAGE, WORKSPACE_FLAG, UI_WORKSPACE],
  );
  assert.deepEqual(
    forwardedScriptFlags(
      { name: CHECK_FAST, args: [] },
      { keepGoing: true, parallel: true },
    ),
    [KEEP_GOING_FLAG, PARALLEL_FLAG],
  );
  assert.deepEqual(
    forwardedScriptFlags(
      {
        name: CHECK_COVERAGE,
        args: [WORKSPACE_FLAG, UI_WORKSPACE],
      },
      { keepGoing: true, parallel: true },
    ),
    [],
  );
  assert.deepEqual(
    forwardedScriptFlags(
      { name: CHECK_LINT, args: [] },
      { keepGoing: true, parallel: true },
    ),
    [KEEP_GOING_FLAG, PARALLEL_FLAG],
  );
});

suiteTest('push suite is the verify-push step set', () => {
  assert.equal(VERIFY_SUITES.push, VERIFY_PUSH_STEPS);
  assert.ok(VERIFY_PUSH_STEPS.length < VERIFY_ALL_STEPS.length);
  const pushOnly = VERIFY_PUSH_STEPS.filter(
    (s) => !VERIFY_ALL_STEPS.some((a) => a.name === s.name),
  );
  assert.deepEqual(
    pushOnly.map((s) => s.name),
    ['check-diff-coverage'],
  );
});

suiteTest(
  'parallel suite marks output-consuming steps with prerequisites',
  () => {
    const build = VERIFY_ALL_STEPS.find((step) => step.name === 'build');
    const bundle = VERIFY_ALL_STEPS.find(
      (step) => step.name === 'check-bundle-budget',
    );
    assert.deepEqual(bundle.dependsOn, [build.id]);

    const pushScripts = VERIFY_PUSH_STEPS.find(
      (step) => step.name === 'check-scripts',
    );
    const pushCoverage = VERIFY_PUSH_STEPS.find(
      (step) => step.name === 'check-diff-coverage',
    );
    assert.deepEqual(pushCoverage.dependsOn, [pushScripts.id]);
  },
);

test('stepLabel renders the npm invocation', () => {
  assert.equal(
    stepLabel({ name: CHECK_LINT, args: [] }),
    `npm run ${CHECK_LINT}`,
  );
  assert.equal(
    stepLabel({
      name: CHECK_COVERAGE,
      args: ['--workspace', '@career-hub/ui'],
    }),
    `npm run ${CHECK_COVERAGE} --workspace ${UI_WORKSPACE}`,
  );
});

test('liveProgress renders completed steps as they finish', () => {
  const output = captureLogs(() => {
    liveProgress().onDone({
      step: { name: CHECK_LINT, args: [] },
      code: 0,
      ms: 1,
      tail: '',
    });
  });
  assert.match(output, new RegExp(`ok +npm run ${CHECK_LINT} \\(1ms\\)`));
});

test('liveProgress renders blocked jobs from the scheduler result', () => {
  const output = captureLogs(() => {
    liveProgress().onDone({
      job: { name: 'check-types', args: [] },
      code: 0,
      ms: 0,
      tail: 'not run because prerequisite(s) failed: build',
    });
  });
  assert.match(output, /NOT RUN npm run check-types \(0ms\)/);
  assert.match(output, /not run because prerequisite\(s\) failed: build/);
});
