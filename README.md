# dev-standards

Canonical gates, agent rulings, hooks, and reusable CI workflows for
`cassiossousa` TypeScript repositories. Consumer repos vendor content from
this repo via a git submodule plus `sync-standards.mjs`, which copies files
into place and fails loudly on drift.

## Layout

| Path | Contents |
|---|---|
| `.github/workflows/` | Reusable `workflow_call` CI jobs (`node-verify`, `secrets-scan`, `workflow-security`) plus this repo's own `ci.yml` |
| `sync/` | `sync-standards.mjs` — the vendoring/drift engine consumers run from the submodule |
| `gates/` | Canonical mirror of consumer `scripts/` trees — portable gate scripts + specs + shared lib + hook implementations (flat files land in consumer `scripts/`, subdirs like `pre-push/`/`new-code/` preserve structure). Consumers map `gates/` → `scripts/` wholesale or file-by-file |
| `hooks/` | Canonical husky hooks, `lint-staged.config.mjs`, `.devin` hooks — Phase 2/3 |
| `config/` | Shared static config (`commitlint.config.mjs`, `tsconfig.base.json`) — Phase 2/3 |
| `agents/` | Canonical `.agents/skills/` + `.agents/agents/` content — Phase 3 |
| `agents-md/` | Canonical AGENTS.md fragments consumers embed between `dev-standards` markers — Phase 3 |

## Adopting in a consumer repo

Full walkthrough: [`docs/adopting.md`](docs/adopting.md). Starter files:
[`templates/consumer/`](templates/consumer/).

1. Add the submodule: `git submodule add https://github.com/cassiossousa/dev-standards.git .standards`
2. Write `standards.config.json` at the repo root (schema: [`sync/README.md`](sync/README.md)) — pick a `profile` (`minimal`, `standard`, `full`) or list `files[]` explicitly.
3. Insert any `agentsMd` marker blocks into `AGENTS.md` (see `sync/README.md`).
4. Run `node .standards/sync/sync-standards.mjs apply` (or add
   `"standards:sync": "node .standards/sync/sync-standards.mjs apply"` and
   `"check-standards-drift": "node .standards/sync/sync-standards.mjs check"`
   to `package.json`).
5. Commit the vendored files + `.standards-sync.json` lockfile.
6. Wire CI: call the reusable workflows from `.github/workflows/ci.yml`
   (see `templates/consumer/.github/workflows/ci.yml`).

Updating: bump the submodule (`git submodule update --remote .standards`),
re-run `apply`, commit. The drift gate (`check`) fails when vendored files,
the lockfile, or the submodule pin diverge from canonical content.

## Rules for contributors

- Edit canonical content HERE, never in a consumer's vendored copy —
  downstream edits are drift and will fail `check`.
- Every gate script carries `node --test` specs including falsification
  cases; `npm test` is the gate.
- Output must be deterministic: no wall-clock, no timestamps in generated
  files, stable ordering.
- Changes land via PR — `main` is protected by rulesets (PR required, no
  force-push on any branch, no branch deletion). Never force-push.
- Scope is TypeScript repos. `job-tracker-api` (Python) is intentionally out
  of scope for now; the layout does not preclude a later `python/` tree.
