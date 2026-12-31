## Hard Forbidden Anti-Patterns (Instant Rejection)

- **NO Type/Lint Escape Hatches:** Never write `any`, `@ts-ignore`,
  `@ts-expect-error`, `@ts-nocheck`, `as unknown as T`, `cast()` to silence
  the checker, `getattr` tricks, or add `eslint-disable` /
  `biome-ignore` / `# type: ignore` / `# noqa` / `pylint: disable` comments
  to make a gate pass - fix the underlying code instead. Narrow unknown
  data at runtime boundaries. Existing suppressions are debt: remove them
  by fixing the code, never by silencing the rule.
- **NO Tautological "Test Theater":** Never write snapshot-only tests or
  `expect(fn).toHaveBeenCalled()`-style mocks that pass when the core logic
  is broken. Assert behavior and state.
- **TDD - NO Behavior Changes Without a Failing-First Test:** Every change
  to runtime behavior - bug fixes, new features, behavior-affecting
  refactors - follows red → green → refactor: write the test that captures
  the intended behavior, RUN it and watch it fail against the current code,
  then implement, then watch it pass. Bug fixes specifically need a
  regression test that (1) fails on the broken code and (2) guards the
  fix. Exempt: docs, config, types-only changes, and test-only changes.
  When a behavior is genuinely untestable, prove it with the narrowest
  real check available BEFORE fixing - never ship an unverified fix.
- **NO Re-Declared Business Constants in Tests:** Specs must not copy
  production constants, patterns, routes, or storage keys - import them
  from source so tests fail when the rule drifts.
- **NO Personal/Sensitive Data Versioned:** CPF, RG, CNH (driver's
  license), birth date, phone, email, full home address (CEP, street,
  neighborhood, number), marital status, and demographic/personal answers
  are PII - they live only in databases and runtime responses, NEVER in
  tracked files, fixtures, snapshots, mocks, tests, docs, or commit
  messages. Test fixtures/mocks use synthetic values only. Contact happens
  via public profiles, not a committed email.
- **NO Unapproved Dependencies:** Do not install new packages without
  explicit approval.
- **NO Unapproved Version Bumps:** Version bumps default to patch; only
  bump minor or major when the user explicitly approves.
- **NO Ghost Files or Dead Code:** Do not leave unused exports, dead
  helpers, or commented-out code blocks behind. Delete dead code
  deterministically - prove non-reachability with the repo's dead-code
  gate (e.g. `knip`, `knip --production`), coverage, and search before
  removing; run the `prune-dead-code` skill for dedicated cleanup
  passes.
- **NO Failure Masking:** Never turn a failure into a success signal: no
  empty or constant-returning `catch`/`.catch()` handlers, no `|| true` /
  `|| :` exit-status masks, no `continue-on-error: true`, no
  `if-no-files-found: warn|ignore`, no `set +e`. Handle it explicitly
  (log + rethrow, consume `steps.<id>.outcome`, or an observable
  fallback) or let it fail loudly. Enforced by `@cassioss/no-failure-masking`
  and the `check-failure-masking` gate.
- **NO Force-Push to `main`:** never run `git push --force`,
  `--force-with-lease`, or any history-rewriting push against `main`.
  Fix mistakes with a new commit (or follow the repo's branching/PR
  policy), and restrict force-pushes to your own unshared feature
  branches.
- **NO Explanatory Prose in Agent Docs and User-Facing Copy:** AGENTS.md
  files, README lead paragraphs that feed external projections, UI strings,
  and rendered pages state facts, rules, and commands - not rationale,
  "what this is" descriptions, or justification essays. Descriptive detail
  is fine inside README bodies; anything an agent reads or a user sees on a
  page must be terse.
