# sync-standards

`sync-standards.mjs` vendors canonical files from the `dev-standards` git
submodule into a consumer repository and verifies the vendored tree has not
drifted. Zero dependencies, Node >= 22, deterministic output.

Consumers run it from the submodule itself, so the tool always matches the
pinned revision:

```sh
node .standards/sync/sync-standards.mjs apply   # vendor files + write lockfile
node .standards/sync/sync-standards.mjs check   # drift gate, exit 1 on drift
node .standards/sync/sync-standards.mjs list    # show resolved mappings
```

`apply --prune` additionally deletes vendored files that are no longer
mapped — but only when their content still matches the lockfile hash (a
file the repo modified after vendoring is kept and reported, since it may
be repo-owned now).

## `standards.config.json`

```jsonc
{
  "version": 1,
  "submodulePath": ".standards",
  "profile": "standard", // optional - see "Profiles" below
  "files": [
    { "from": "gates/lib/", "to": "scripts/" },
    { "from": "gates/check-ascii.mjs", "to": "scripts/check-ascii.mjs" },
    { "from": "hooks/husky/", "to": ".husky/" },
    { "from": "agents/skills/pr-description-writing/", "to": ".agents/skills/pr-description-writing/" }
  ],
  "agentsMd": {
    "file": "AGENTS.md",
    "fragments": ["universal-rules", "gate-tiers"]
  },
  "gateConfig": {
    // Opaque to the sync engine - consumed by the vendored gate scripts.
    "scanDirs": ["src", "scripts"],
    "diffSizeMaxFiles": 120
  }
}
```

`files` may be omitted entirely (agentsMd-only consumers are valid); when
present it is merged on top of the selected profile.

### Profiles

`"profile"` names a curated mapping set from `sync/profiles.json` so new
consumers don't hand-pick dozens of `files[]` entries. Available profiles:

- `minimal` — sync libraries, verify-all/pre-commit orchestration, the
  script orchestrators, husky hooks, lint-staged, and commitlint. Bring
  your own gates; the engine runs whatever `gateConfig.verify.suites`
  declares.
- `standard` — `minimal` plus every portable `check-*` gate, the
  `new-code/` and diff-coverage machinery, agent guard/context hook
  implementations, `.devin/config.json` permissions, and an inert
  `.devin/hooks.v1.example.json` template. Hook *registration* is opt-in:
  the sync engine never writes `.devin/hooks.v1.json` - a consumer that
  wants the hooks copies the example into place itself.
- `full` — `standard` plus the canonical `.agents/skills/` and
  `.agents/agents/` content.

Profiles chain via `extends` (child entries override parent entries on the
same `to` target). Explicit `files[]` entries are applied after the
profile: an explicit entry whose `to` matches a profile target replaces
that profile mapping (the opt-out escape hatch), while duplicate `to`
targets *within* `files[]` are still rejected. `files[]` cannot subtract a
profile file - pick a smaller profile instead.

### `files[]`

Explicit opt-in list — a repo vendors exactly what it declares. `from` is
dev-standards-relative, `to` is repo-relative. Both must be relative paths
inside their roots: absolute paths, `..` segments, targets inside
`.standards/` or `.git/`, and duplicate targets are rejected.

- File mapping: `{ "from": "a/b.mjs", "to": "x/y.mjs" }` copies one file.
- Directory mapping: `{ "from": "a/dir/", "to": "x/dir/" }` copies the whole
  tree recursively, preserving internal structure (`a/dir/sub/f` →
  `x/dir/sub/f`). Trailing slashes on `to` are optional.

Mapping onto a consumer's *existing* paths is the intended use — vendored
content replaces file contents in place, so `package.json` script paths and
relative imports keep working.

### `agentsMd`

`file` is the repo's constitution file (usually `AGENTS.md`). Each name in
`fragments` must exist as `agents-md/<name>.md` in dev-standards and appear
in the target file between markers:

```markdown
<!-- dev-standards:begin universal-rules -->
...canonical content, managed by sync...
<!-- dev-standards:end universal-rules -->
```

`apply` rewrites each marked block with the canonical fragment; `check`
fails on drift inside a block, on missing markers, on marker blocks that are
not declared in `fragments`, on duplicate begin markers, and on nested
blocks. Content outside markers is repo-owned and never touched.

To adopt a fragment, add the empty marker pair to `AGENTS.md` once, then run
`apply`. To drop one, remove it from `fragments` and delete its marker
block.

### Lockfile: `.standards-sync.json`

Written by `apply`, committed to the consumer repo:

```json
{
  "version": 1,
  "submoduleSha": "<git rev-parse HEAD of .standards>",
  "files": { "scripts/check-foo.mjs": "<sha256>", "...": "..." }
}
```

`files` covers byte-managed vendored files only — `AGENTS.md` is excluded
because it is partially repo-owned (its drift is checked via marker-block
rendering instead). `check` fails when the lockfile is missing/invalid, a
vendored file drifted or went missing, a mapped file was orphaned, or the
submodule HEAD no longer matches `submoduleSha`.

### Escape hatch

A repo that needs a gate variant removes that mapping from `files` and
keeps a repo-local copy under any path it likes. The drift gate only polices
declared mappings; undeclared files are invisible to it.
