@AGENTS.md

## Claude Code notes

- **Skills in this repo** (`.claude/skills/`):
  - `build-step`: implement one plan step (`/build-step D3.2`).
  - `update-plan`: change the build plan.
  - `strukt-diagnostics`: read Strukt's local diagnostics and keep a findings file.
  - `security-audit`: security guidance and full audits (from `cloudflare/security-audit-skill`, pinned in `skills-lock.json`).
- **Verifying UI work:** load the page in Chrome (serve it on localhost; `file://` URLs don't work with the browser tools) and look at it. Compare new UI with the app's neighboring screens in both themes, and run a jsdom check that the rendered DOM has no `undefined`.
- **Pushing:** never push or open PRs without being asked.
