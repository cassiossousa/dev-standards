# Consumer starter files

Copy these into a new repo to adopt dev-standards, then adjust:

- `standards.config.json` → repo root. Pick a `profile` (`minimal`,
  `standard`, `full`) and tune `gateConfig.verify.suites` to your real
  npm scripts. Add empty `<!-- dev-standards:begin <name> -->` /
  `<!-- dev-standards:end <name> -->` marker pairs to `AGENTS.md` for each
  declared fragment before running `apply`.
- `.github/workflows/ci.yml` → `.github/workflows/`. Calls the reusable
  workflows pinned by commit SHA (zizmor requirement); swap in your `verify-command`.
- `package-scripts.json` → merge the shown scripts into `package.json`.

Bootstrap:

```sh
git submodule add https://github.com/cassiossousa/dev-standards.git .standards
node .standards/sync/sync-standards.mjs apply
```

See `docs/adopting.md` for the full walkthrough.
