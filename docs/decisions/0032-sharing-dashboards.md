# 0032: Sharing dashboards through spaces and a repo for Home

Status: accepted on 9 November 2026, provisional (owner's answer 13, decided while the owner was away). Adds to ADR 0015, ADR 0026 and ADR 0029.

## Decision

1. **Small edits and structural changes.** `dashboardChange` in `@strukt/shared` sorts a change. Small: the title and description, moving and resizing widgets, and a widget's own words (`label`, `note`, `empty`, a section's `title`, a text widget's `markdown`). Structural: everything else, which is a widget added or removed, a widget's component, data or any other prop, a source, the refresh, a var's default and the range and filter bar. A new dashboard and a deleted one are structural.
2. **A committed project dashboard's structural change goes in a space.** Committed means git tracks the file at the main checkout's HEAD. The change never lands in the main checkout silently: `dashboards.files.save` refuses it, and `dashboards.changes.save` puts it in a space after a card that says what changed and asks where. The default is a new blank space on `strukt/dashboard-<id>` (then `-2`, …) with the file written in, uncommitted, and a brief in `.strukt/local/brief.md` saying what changed and to commit it. The dashboard's open space takes later changes, and you can pick any open space of the project instead. `dashboard_space_changes` remembers which space holds a change. Committing is `dashboards.changes.commit` (only that file, never pushed). The PR is the space's usual Open a draft PR.
3. **What stays as before.** Small edits and dashboards not committed yet are written in the main checkout and show in Saved in the repo. Deleting a dashboard still goes through Saved in the repo. A dashboard whose change waits in a space is edited from the space's version, and Change with AI changes that one. The tab still shows the main checkout's version, with a bar naming the space.
4. **Calls are confirmed after the merge.** A change in a space doesn't touch the main checkout's file, so its calls aren't confirmed when it is saved. Once it is merged and pulled, the new calls wait for your confirm like any change from a pull (ADR 0015).
5. **A repo for Home's dashboards.** Home › Dashboards offers Connect a repo for Home dashboards: pick a repo from the code host's list, paste a link, or create one (`projects.hostRepos`, `projects.repoOwners`, `createRepo`). It is cloned into `<data>/home-dashboards`, never inside a project, and `home_dashboard_repo` holds it. An empty repo gets one first commit (a README and `projects.json`) on its default branch so PRs have a base. That is the only commit Strukt ever pushes to the default branch.
6. **The repo's layout.** `dashboards/<id>.json` in the same spec format, and `projects.json` mapping a key to `{ repo, app }`, where `repo` is `owner/name` on the code host or the folder's name. In the repo a source's `project` is that key. Each Mac maps it to its own project with the same repo and app folder. A project the Mac doesn't have keeps the key, so its server reads as missing and the dashboard shows Connect … to view this dashboard, as for any `needs_server` source.
7. **Every change asks first.** With a repo connected, saving a Home dashboard (Edit, Change with AI, rename, duplicate, delete, a copy into Home) keeps the change on this Mac (`home_dashboard_changes`) and shows it at once. In Home a card then asks Share this change with your team? (a copy made from a project page shows the bar instead). On yes Strukt commits it on `strukt/dashboards/<id>` from the fetched default branch, pushes the branch and opens a draft PR through the code host provider. A later change to one in review is one more commit on its branch. Keep it on this Mac leaves it with a bar and a Share… button. Strukt never merges, approves or marks a PR ready.
8. **Nothing private goes in.** Before a commit the spec passes the spec schema (no secret-named arguments or vars), the runtime-data check of `.strukt/` files, and a scan of every string for a key-shaped value. A refusal commits and pushes nothing. Fetched values, approvals and `dashboard_views` stay in the database.
9. **Fetching.** An housekeeping job fetches every 5 minutes, slower while you're away, every 30 minutes in low-bandwidth mode, never offline and not while memory is critical. The window fetches when it comes back to the front, at most once a minute, and Fetch now is in the repo's menu. The clone is Strukt's own, so it follows the default branch with a hard reset. After a fetch a change the default branch now has is cleared, a merged PR clears its change, a closed one says so, and a change whose file the default branch changed since is a conflict.
10. **Conflicts, plainly.** The bar says "… changed on main while yours waited. Keep yours or take theirs." Keep mine adds a merge of the default branch to the PR's branch that keeps your file, so the PR merges cleanly. Take theirs drops your change. A closed PR offers Share again or Drop it.
11. **Without a repo nothing changes.** Home's dashboards stay in `<data>/dashboards/`. Connecting leaves those files in place and turns each one the repo doesn't have into a change waiting to be shared. Disconnecting removes the clone and the changes not shared, and Home goes back to the files on this Mac.

## Why

- A dashboard is shared config. A change to what it shows should be reviewed like code, on a branch, and not slip into the next commit of whatever else is in the main checkout.
- Small edits are kept out of that path, so nudging a widget doesn't start a space and a PR every time.
- One repo for Home's dashboards gives a team the same app-wide dashboards with the review and history they already use, without accounts or a Strukt server.
- Keeping the change on this Mac until you confirm means the confirm card is the external action, as the rule for external actions asks.

## Consequences

- Migration 0029 adds `dashboard_space_changes`, `home_dashboard_repo` and `home_dashboard_changes`. A space can start with files written in (`setup.write`).
- New procedures, each with its bridge entry, engine shape, TUI key and generated docs: `dashboards.changes.list`, `save`, `commit` and `dashboards.repo.status`, `connect`, `disconnect`, `fetch`, `share`, `resolve`.
- Committing in Home's clone uses the person's git name and email. Without them sharing fails and says how to set them.

## Open questions for the owner

- Moving and resizing widgets count as small. If "shape" was meant to include layout, flip `place` in `dashboardChange`.
- Deleting a committed project dashboard still goes through Saved in the repo, not a space.
- Each shared Home change is its own PR, not one PR for several.
