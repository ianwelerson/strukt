@AGENTS.md

## Claude Code notes

- **Skills in this repo** (`.claude/skills/`):
  - `build-step`: implement one plan step (`/build-step D3.2`).
  - `update-plan`: change the build plan.
  - `parity-check`: compare a Strukt feature with the private reference, clean-room safe.
- **Subagent:** `clean-room-reviewer` checks a diff for anything that crosses the clean-room line. Run it before every commit that touches product code or docs.
- **Verifying UI work:** load the page in Chrome (serve it on localhost; `file://` URLs don't work with the browser tools) and look at it. Compare new UI with the app's neighboring screens in both themes, and run a jsdom check that the rendered DOM has no `undefined`.
- **Pushing:** never push or open PRs without being asked.
