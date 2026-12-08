## Agent skills

**Skills live in exactly one place: `.agents/skills/<name>/SKILL.md`.** All
current skills are there; ALL new skills must be created there. No other
directory may store skills - `.devin/` holds only Devin tool config, and no
new skills folders may be created anywhere else. Custom subagent profiles
live in `.agents/agents/<name>.md` (profile id comes from the `name:`
frontmatter). Some skills are vendored from `cassiossousa/dev-standards` -
edit them there, never in the vendored copy (the drift gate will fail).

**Consult skills at planning start.** Before writing ANY plan or starting
ANY task, inventory `.agents/skills/` and load every skill whose
description matches the work - at minimum during planning stages, and again
before implementing.

Skills vendored from dev-standards include the GitHub-facing writing skills
(`pr-description-writing`, `pr-thread-replies`, `pr-review-lens`,
`code-comment-style`) and the delegation skills (`epic-chunk`,
`review-council`, `hill-climb`). Repo-specific skills stay local. The
writing skills govern GitHub-facing prose only; they never override repo
gates, and nothing they produce is published without explicit user
approval.
