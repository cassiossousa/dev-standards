# Adopting dev-standards in a consumer repo

Canonical gates, hooks, agent skills, and reusable CI workflows, vendored
into your repo via a git submodule + `sync-standards.mjs`. Everything below
assumes a TypeScript repo on Node >= 22.

## 1. Add the submodule

```sh
git submodule add git@github.com:cassiossousa/dev-standards.git .standards
```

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

## 5. Wire CI to the reusable workflows

```yaml
permissions:
  contents: read
  pull-requests: read # ceiling for secrets-scan's gitleaks job

jobs:
  verify:
    uses: cassiossousa/dev-standards/.github/workflows/node-verify.yml@v1
    with:
      verify-command: npm run verify
  secrets:
    uses: cassiossousa/dev-standards/.github/workflows/secrets-scan.yml@v1
  workflows:
    uses: cassiossousa/dev-standards/.github/workflows/workflow-security.yml@v1
```

The top-level `permissions` block is a ceiling for every called workflow —
omit `pull-requests: read` and the run fails at startup before any job
executes.

`node-verify` checks out submodules (`submodules: true`), runs `npm ci`,
then your `verify-command`. `workflow-security` runs zizmor over **your**
workflow files. Reference `@v1` (moving major tag) or pin a commit SHA for
reproducibility.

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

## Release/tagging notes

- Workflows reference `@v1`, a moving major tag maintained on this repo.
- Semver tags (`v1.0.0`, ...) mark consumer-visible changes to gates,
  profiles, or the sync engine.
- `sync/profiles.json` changes are consumer-visible: adding/removing
  profile entries changes what `apply` writes downstream.
