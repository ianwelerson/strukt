# 0044: The config space, where a repo's .strukt/ changes collect

Status: accepted on 10 November 2026. Amends ADR 0015 (project config in the repo), ADR 0032 (structural dashboard changes go in a space) and D18.1. The number is the next free one when this lands. Renumber if another ADR took it.

## Decision

1. **Space kinds.** A space has an internal kind, `default` or `config` (`spaces.kind`, migration `0032_space_kind`). It isn't shown or chosen. A `config` space is a repo's config space: the one open space where its `.strukt/` changes collect before they are committed and shipped as a PR, like any space. A repo has at most one open at a time. Closed (archived, done, merged) it stops being one, and the next change starts a new one.
2. **Strukt still writes in the main checkout.** Settings, MCP servers, API sources, dashboards, workflows and logos are written to the main checkout's `.strukt/`, where they take effect on this Mac. Nothing is committed from there by Strukt any more.
3. **One action everywhere.** Every place that used to commit or open a space for `.strukt/` (Saved in the repo, a project dashboard's toolbar, the structural-change card, adding a project with its config in the repo) now says **Add to the config space** when the repo has one open, and **Start a config space** when it doesn't. A confirm lists the files and where they go. Adding copies the main checkout's files into the config space, uncommitted, deletions included. Starting opens a blank space titled "Project config" on a free `strukt/config` branch (or the `strukt/config` branch the config was last committed on, when no space has it), with those files and a brief that says what it is for. You commit there and open a draft PR through the usual steps. A structural dashboard change goes into the config space too, and still stays out of the main checkout until it is merged (ADR 0032).
4. **What waits, and what doesn't.** Saved in the repo shows the config space, each file waiting there (not committed or committed), the files on this Mac it doesn't have yet, and files changed in both places. A file the config space already has reads "In the config space".
5. **Watched while open.** The engine watches each open config space's `.strukt/` (a file watcher, plus a 5 s check that catches a missed change). A change made there, by hand or by its agent, is copied to the main checkout when that file has no other change there: it matches the repo's HEAD or what was last copied. Otherwise it is left as it is and named as changed in both places. Each change raises `repo_config.changed`, and the screens that read `.strukt/` (Saved in the repo, Dashboards, Connections, project settings) read again. A dashboard file whose own change waits in that space isn't copied (rule 3).
6. **Recognizing one.** A space Strukt opened for the config before this decision (an open space on `strukt/config` or `strukt/config-N`) is taken as the config space as it is. Any other open space whose only changes are in `.strukt/` is offered, in Saved in the repo and in the confirm, as "Use as the config space", and becomes it after you confirm.

## Why

- Each save to the repo made its own commit or its own space (`strukt/config-2`, `strukt/dashboard-<id>`, …). Config changes are small and related, and reviewing them one PR at a time was noise.
- A repo could already have a space holding a project-config commit, and the next change belonged there.
- Editing `.strukt/` in the space (by hand or with its agent) changed nothing on this Mac until merged and pulled.

## Consequences

- `configSpace.status`, `configSpace.add` and `configSpace.use` in the API, CLI (`strukt config-space …`) and TUI. `repoConfig.openForCommit` now adds to or starts the config space. `repoConfig.commit` stays for the command line. The app no longer offers it, nor the one-dashboard Commit on the change bar.
- Copying a config space's edits writes to the main checkout's `.strukt/`, never through a link, and only into a file with no other change there. Nothing outside `.strukt/` is ever touched, and `local/` is never copied.
- The kind is internal for now. A visible or user-chosen kind would be a new decision.
