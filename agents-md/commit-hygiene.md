## Definition of Done - gate tiers

Default to targeted local checks; CI is the authoritative full gate.

| Tier        | When                                                              |
| ----------- | ----------------------------------------------------------------- |
| Pre-commit  | Every commit - fast file-scoped checks on staged files only       |
| Commit-msg  | Every commit - conventional-commit format enforced                |
| Pre-push    | Every push - fast repo gates within a small time budget           |
| CI          | Every push/PR - the authoritative merge gate                      |
| Manual deep | High-risk changes only - runtime/deep checks CI excludes          |

Before finishing ANY task:

1. Stage the files you changed and run the staged-file gate (e.g.
   `npx lint-staged` or the repo's `verify-pre-commit`); fix failures and
   re-stage.
2. Run the narrowest checks that cover the change (typecheck, focused
   tests, lint).
3. Do NOT run the full local gate for routine small changes - CI runs it
   on every push/PR. Run it manually only for broad refactors,
   dependency/build-system changes, or explicit user request.

**Commit-path check:** targeted checks green do NOT prove the change can
be committed. After editing files, stage them and run the staged-file gate
(or attempt the commit itself) and fix any failure. Never finish a task
leaving `git commit` broken. If a hook failure is environmental, fix the
tooling - do not bypass the hook.
