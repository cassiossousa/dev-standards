# AGENTS.md — dev-standards

Canonical source of gates, agent rulings, hooks, and reusable CI workflows
vendored into `cassiossousa` TypeScript repos. Read `README.md` for the
consumer contract and `sync/README.md` for the manifest schema.

## Rules

- **Edit here, never downstream.** Consumer repos contain vendored copies;
  their drift gate fails on local edits. Changes land in this repo, then
  consumers bump the submodule and re-run `sync-standards.mjs apply`.
- **Deterministic output.** No wall-clock reads, no timestamps in generated
  files (`.standards-sync.json`, rendered AGENTS.md blocks), stable sort
  order everywhere. Same discipline as the gates being shared.
- **Tested gates.** Every script under `sync/` and `gates/` carries
  `node --test` specs including falsification cases (feed it a known
  violation, assert it fails). `npm test` is the gate.
- **Zero new dependencies without approval.** The sync engine and portable
  gates are dependency-free ESM on purpose — consumers vendor them into
  repos with different toolchains.
- **Patch-only version bumps by default.** Version bumps default to patch;
  only bump minor or major when the user explicitly approves.
- **Content stays stack-agnostic.** `gates/`, `hooks/`, `agents/`,
  `agents-md/` hold TypeScript-repo-agnostic material only. Repo-specific
  rules (portfolio, job-tracker, API contract) do NOT belong here.
- **Pull requests required on `main`.** The `main-protection` ruleset
  rejects direct pushes, force-pushes, and branch deletion on `main` for
  everyone (no bypass actors); feature branches may be force-pushed with
  `--force-with-lease`. Merges are squash-only and only after the
  required checks (`verify`, `gitleaks`, `zizmor`) are green.

## Layout

- `sync/` — vendoring + drift engine (`apply` / `check` / `list`) and the
  `profiles.json` catalog of curated `files[]` sets (`minimal`,
  `standard`, `full`; `standard`/`full` extend their parent).
- `gates/` — canonical mirror of consumer `scripts/` trees: portable
  gates + specs + shared lib + hook implementations, flat at the top
  level with consumer-matching subdirs (`pre-push/`, `new-code/`).
  Relative imports must resolve identically after vendoring, so this
  tree mirrors the consumer `scripts/` layout 1:1 (consumers typically
  map `{"from": "gates/", "to": "scripts/"}`).
- `hooks/` — husky hooks, lint-staged, `.devin` hooks (files that do NOT
  land in consumer `scripts/`).
- `config/` — shared static config (commitlint, tsconfig base).
- `agents/` — canonical `.agents/skills/` and `.agents/agents/` content.
- `agents-md/` — AGENTS.md fragments consumers embed between markers.
- `.github/workflows/` — reusable `workflow_call` jobs; this repo's `ci.yml`
  dogfoods them.
