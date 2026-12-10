# Adopting dev-standards in a consumer repo

Canonical gates, hooks, agent skills, and reusable CI workflows, vendored
into your repo via a git submodule + `sync-standards.mjs`. Everything below
assumes a TypeScript repo on Node >= 22.

## 1. Add the submodule

```sh
git submodule add git@github.com:cassiossousa/dev-standards.git .standards
```

For a **public** consumer repo use the https URL instead
(`https://github.com/cassiossousa/dev-standards.git`) — external
contributors cannot be assumed to have SSH keys.

The submodule is the pinned canonical source — consumers never edit files
under `.standards/`; the drift gate (`check`) fails on divergence.

## 2. Write `standards.config.json`

See `sync/README.md` for the full schema. Minimal adopter:

```json
{
  "version": 1,
  "submodulePath": ".standards",
  "profile": "full",
  "agentsMd": { "file": "AGENTS.md", "fragments": ["universal-rules"] },
  "gateConfig": {}
}
```

- `profile` picks a curated file set (`minimal`, `standard`, `full`) from
  `sync/profiles.json`; `files[]` merges on top for repo-specific tweaks.
- `agentsMd.fragments` renders canonical blocks into `AGENTS.md` between
  `<!-- dev-standards:begin <name> -->` markers — add the empty marker
  pairs first, then `apply` fills them.
- `gateConfig` is opaque to the sync engine; vendored gates read it for
  scan dirs, suite definitions, allowlists, etc.

A ready-made starter lives in `templates/consumer/`.

## 3. Vendor the files

```sh
node .standards/sync/sync-standards.mjs apply
```

Commit the vendored files plus `.standards-sync.json` (the drift
lockfile). From then on the sync engine always runs **from the submodule**,
so it matches the pinned revision.

Two repo-local hygiene items the pilot consumer needed:

- `.gitattributes` with `* text=auto eol=lf` — without it, Windows
  checkouts hand husky hooks CRLF line endings and they fail in bash.
- Vendored files are canonical bytes: the canonical
  `lint-staged.config.mjs` already excludes every path in
  `.standards-sync.json` (plus `agentsMd.file`) from oxlint/biome/
  prettier/secretlint, and honors `lintStaged.ignore` for
  consumer-specific paths. Your **repo linters** need the same exclusion
  (`.prettierignore`, `biome.json` `files.includes`, `.oxlintrc.json`
  `ignorePatterns`, or your eslint `ignores`) — prettier/biome defaults
  will otherwise reformat vendored files and the drift gate fails.

## 4. Add the npm scripts

```json
{
  "standards:sync": "node .standards/sync/sync-standards.mjs apply",
  "check-standards-drift": "node .standards/sync/sync-standards.mjs check"
}
```

Wire `check-standards-drift` into your verify suite / CI so vendored drift
fails loudly. If you vendor the husky hooks, `.husky/pre-commit` calls
`npm run verify-pre-commit` and `.husky/pre-push` calls
`npm run verify-pre-push` — provide those scripts (the vendored
`verify-all.mjs` machinery can back them; see `gateConfig.verify.suites`).

## 4a. Exemptions are proven, not trusted

Every allowlist/exception mechanism is backed by one deterministic gate per
category — a `reason` string is documentation, never proof:

- `.regression-gate-allowlist.json` entries require a `category`
  (`entrypoint` — the only live category); `confirm-allowlist.mjs`
  mechanically proves each one (an index.html/package.json entry
  reference). Stale entries fail. The retired `covered-elsewhere`
  category was removed with the test-mapping gate — every other target
  must produce real coverage data.
- `gateConfig.dependencyVersions.allowlist` entries are proven inline by
  `check-dependency-versions.mjs`: duplication must be forced by mutually
  exclusive declared ranges or an unsatisfiable resolved version.
- Other `gateConfig` exemption keys (`newCodeTests.exemptSegments`,
  `newCodeTests.infrastructureScripts`,
  `scriptOrchestration.singleProcessGates`, `duplicateCode.ignore`,
  `lintStaged.ignore`, `dataLiterals.exemptFragments`) are proven by the
  same `confirm-allowlist.mjs` run (via `gate-exemptions.mjs`) — each
  entry must match real paths and must not hide coverage-measurable
  targets or hand-written source.

Wire `confirm-allowlist` into `gateConfig.verify.suites` (it is a cheap,
filesystem-only check).

## 4b. Diff coverage ratchet (CI only)

`check-diff-coverage.mjs` replaced the retired `check-new-code-tests`
same-diff test-mapping gate. It runs **only on CI** (suite `all`, never
pre-commit/pre-push) and enforces "coverage never goes down" instead of
"every change ships a spec":

- Changed target files (`isTargetFile`: `apps/*/src`, `packages/*`,
  `scripts/*`, `orchestrators/*`) are compared against a committed
  `.coverage-baseline.json` — line coverage always, branch coverage for
  jest workspaces (V8 script coverage is line-only).
- A drop beyond `gateConfig.diffCoverage.epsilon` percentage points
  (default 0.5) fails; a file absent from the baseline must meet
  `gateConfig.diffCoverage.floors[<area>]` (fallback 80/80).
- Files jest `collectCoverageFrom` excludes produce no istanbul entry and
  are skipped silently — no per-file test is demanded. `scripts/` files
  with no V8 entry DO fail (nothing executed them).
- `.regression-gate-allowlist.json` scope `"diff-coverage"` excuses a
  file entirely (category `entrypoint`) — use it for bootstrap files
  coverage can never measure.

Wire-up: add the step to suite `all` with `dependsOn` on every coverage
producer (jest `--coverage` steps + `run-scripts-coverage`), commit a
`.coverage-baseline.json` generated via
`node scripts/check-diff-coverage.mjs --update-baseline`, and set
`gateConfig.diffCoverage.floors` to mirror your jest
`coverageThreshold.global` values per workspace.

**Migration from check-new-code-tests:** remove the gate from
`gateConfig.verify.suites`, `package.json` scripts, pre-push gate lists,
and `gateConfig.scriptOrchestration.singleProcessGates`; delete
`covered-elsewhere` allowlist entries (the category no longer exists);
re-scope `test-mapping` entries to `diff-coverage` or drop them; run
`sync apply --prune` to delete the orphaned `scripts/new-code/*` files.

## 5. Wire CI to the reusable workflows

```yaml
permissions:
  contents: read
  pull-requests: read # ceiling for secrets-scan's gitleaks job

jobs:
  verify:
    # zizmor's unpinned-uses audit requires a commit SHA, not a tag.
    # Bump the SHA and the trailing version comment together on releases.
    uses: cassiossousa/dev-standards/.github/workflows/node-verify.yml@<sha> # vX.Y.Z
    with:
      verify-command: npm run verify-all
  secrets:
    uses: cassiossousa/dev-standards/.github/workflows/secrets-scan.yml@<sha> # vX.Y.Z
  workflows:
    uses: cassiossousa/dev-standards/.github/workflows/workflow-security.yml@<sha> # vX.Y.Z
```

The top-level `permissions` block is a ceiling for every called workflow —
omit `pull-requests: read` and the run fails at startup before any job
executes.

`node-verify` checks out submodules (`submodules: true`), runs `npm ci`,
then your `verify-command`. `workflow-security` runs zizmor over **your**
workflow files — which is why the reusable refs must be SHA-pinned: its
blanket `unpinned-uses` policy rejects tag refs like `@v1`.

## 6. Contributor bootstrap (put this in CONTRIBUTING.md)

```md
This repo vendors shared gates from the `dev-standards` submodule.

    git clone --recurse-submodules <repo-url>
    # or, after a normal clone:
    git submodule update --init --recursive
    npm ci

`npm run check-standards-drift` verifies the vendored files match the
pinned submodule; `npm run standards:sync` re-vendors after a submodule
bump. Do not edit vendored files - they are regenerated.
```

## 7. Updating standards

```sh
git submodule update --remote .standards
npm run standards:sync
# review the diff, commit, open a PR
```

`.standards-sync.json` records the exact submodule SHA and per-file
hashes, so `check` catches both content drift and pin drift. Dependabot
does not bump git submodules — the bump is a deliberate manual step (or
script it in your own automation).

If your repo's npm scripts are plain commands (no `run-script-plan`
fan-out), set `gateConfig.verify.nestedParallel: []` — otherwise
`verify-all --parallel --keep-going` forwards those flags into scripts
like `tsup`/`eslint` that reject them. Only list scripts that actually
implement the nested plan runner.

## Release/tagging notes

- Workflows are consumed by commit SHA (zizmor requirement); the `v1`
  major tag marks the current compatible line, and each release's SHA is
  what consumers pin.
- Semver tags (`v1.0.0`, ...) mark consumer-visible changes to gates,
  profiles, or the sync engine.
- `sync/profiles.json` changes are consumer-visible: adding/removing
  profile entries changes what `apply` writes downstream.
