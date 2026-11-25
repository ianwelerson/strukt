# Strukt product review, November 2026

A review and test pass over every surface, written for the agents who will fix what it finds. Nothing in Strukt's code was changed. Screenshots are in the review scratchpad (paths under [Screenshots](#5-screenshots)).

Scope notes:

- The renderer ran in Chrome on sample data (`pnpm --filter @strukt/ui dev`, port 5310). The engine ran from source on an isolated data folder (`STRUKT_HOME=/tmp/skr`) with the fake agent and an in-memory secret store, driven through the CLI against the `harbor` repo. The packaged app was not run: a dev build would share the owner's Keychain (see F-SEC-2).
- Work already in flight is not repeated as a finding: problems 1 to 6 (branch `dashboard-setup-ux`), 7 (`linear-mcp-tracker`), 8 and 9 (editor and sidebar). Where this review found more in those areas, it says so and marks it "beyond the in-flight fix".
- Severity: **blocks** (a flow fails or is unsafe), **confusing** (the user can't tell what happened or what to do), **polish** (looks or reads inconsistent).

## 1. Test plan and results

Result key: **pass**, **issue** (works, with findings), **blocked** (can't finish the flow), **not run** (with the reason).

### Shell

| Flow                                  | Result | What was seen                                                                                                                                                                               |
| ------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sidebar by project and by state       | issue  | By state, group labels ("Needs you", "Your turn") are mixed case at nearly the row size, unlike the uppercase "ALL PROJECTS" label. Sibling of known problem 9 (F-CON-4).                   |
| Status bar left item follows the view | issue  | Shows a blue "Home" item on Work, Code Review, Activity, Settings and the project page (F-CON-6).                                                                                           |
| Counts agree across surfaces          | issue  | Needs you: sidebar 1, status bar 1, Home vital 2. Work slots: Home vital 2/4, Activity and status bar 1/4. Queue: switcher "3 queued", Work's Up next 2, Home "Up next is empty" (F-STA-1). |
| Switcher (⌘K)                         | pass   | Breadcrumb and counts show.                                                                                                                                                                 |

### Home

| Flow                       | Result | What was seen                                                                                                                                |
| -------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Chat, Ready to create card | pass   | Card, brief, four actions.                                                                                                                   |
| Overview                   | issue  | Count mismatches above. "Up next is empty." has no action (F-STA-2).                                                                         |
| Dashboards, New dashboard  | issue  | Opens the Home chat on the unrelated pricing conversation (problem 6, also on Home: F-MIS-1).                                                |
| Composer                   | issue  | Home's composer ("Space, Project, Source", "34% context") differs from a space's ("model, attach, /", "18%") with no model picker (F-CON-7). |

### Work, Code Review, Activity

| Flow                             | Result | What was seen                                                                                                                                                                  |
| -------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Work board                       | issue  | Status words mix the tracker's casing ("In Progress", "In Review") with Strukt's ("In review"). Header says "New brief", the docs and shortcut say "Add to Up next" (F-COP-3). |
| Work refresh vs Code Review sync | issue  | Same action, "Refresh" in Work and "Check now" in Code Review; different button weights for the header's main action (F-CON-5).                                                |
| Code Review list and Overview    | pass   | Findings, verdict, Edit the draft review.                                                                                                                                      |
| Activity Overview                | pass   | Live flow, vitals, memory timeline.                                                                                                                                            |

### Project page

| Flow                                                  | Result | What was seen                                                                                                                                                                          |
| ----------------------------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overview                                              | issue  | Dashboards card says "Connect an MCP server, then ask for one", pointing at the chat (F-MIS-1). Card link words vary: "details ›", "open ›", "Open", "Edit" (F-CON-8).                 |
| Dashboards, New dashboard and Change with AI          | issue  | Both open the generic project chat (problem 6).                                                                                                                                        |
| Connections header                                    | issue  | The intro lays out as a column: icon alone, text, then a full-width "Add MCP server" bar (F-CON-1).                                                                                    |
| Connections, Make a dashboard and Explore this server | issue  | Both jump to the project chat (F-MIS-1, F-MIS-2).                                                                                                                                      |
| Connections, server cards                             | issue  | A different card from Settings' for the same server (F-SHR-1). "Used by: Chat, spaces, Home" is a constant, not data (F-STA-4). App-wide servers show no status here at all (F-STA-3). |
| Connections, Add MCP server                           | issue  | A different form from Settings' (F-SHR-2).                                                                                                                                             |

### Settings

| Flow                         | Result | What was seen                                                                                                                                    |
| ---------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Features                     | pass   |                                                                                                                                                  |
| Integrations, built-in cards | issue  | Claude card shows "Connected" and then tells you in text to go to Settings › Setup and health, with no button (F-STA-5).                         |
| Integrations, MCP cards      | issue  | Shows category and mapping, but no status pill when connected; has Install, Check again and token renewal that the project card lacks (F-SHR-1). |
| Integrations, Add MCP server | issue  | Placeholder-only fields, no labels (F-COP-4). Offers SSE, which the project form doesn't (F-SHR-2).                                              |
| Recommended, Discover        | issue  | "Connect" here, "Connect…" on the project page and in Discover (F-COP-2).                                                                        |

### Engine flows on `harbor` (CLI, isolated engine, fake agent)

| Flow                                    | Result  | What was seen                                                                                                                                                                                              |
| --------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `doctor`                                | issue   | Checks git, CLT, Node, gh, disk, AI. Not `npx`, `uvx` or `uv`, which MCP servers need (F-SHR-6).                                                                                                           |
| `projects inspect`                      | issue   | Leaves out `apps/api` and `apps/board`: their scripts are `api:dev` and `board:dev`, so they're treated as libraries, with no note (F-STA-6).                                                              |
| `projects add` without `--environments` | issue   | Ignores the repo's `.strukt/project.json` (Develop on `develop`) and makes Main on `main`. The window's Add a project applies it (F-SHR-4).                                                                |
| `projects add` leaves the repo alone    | pass    | `.strukt/` unchanged.                                                                                                                                                                                      |
| `mcp project`                           | pass    | The repo's `resend` server shows as waiting, with its command and warnings. Its entry names no secret (see F-SHR-3).                                                                                       |
| `mcp add` with a missing program        | issue   | Status failed with a clear reason. `mcp list` shows only ID, status and project, without the reason (F-STA-3).                                                                                             |
| Space from an existing branch           | blocked | `spaces create --from-branch` sets base = the branch itself. `prs draft` reports 0 commits, `prs open` says "There are no commits to open a PR with." after a real commit, with no cause or fix (F-BLK-1). |
| Space on a new branch from Develop      | pass    | Ready in seconds, base `develop`.                                                                                                                                                                          |
| Fake agent turn                         | pass    | Timeline, tool rows and usage recorded.                                                                                                                                                                    |
| CLI output                              | issue   | `ai timeline`, `mcp project` and `repo-config status` print raw JSON in the text mode (F-COP-5).                                                                                                           |
| Engine idles out                        | issue   | The engine stops when no window is connected, and any CLI command starts the default one again, which uses the Keychain (F-SEC-2).                                                                         |

| Local checks before a draft PR | blocked | `prs open` on the new-branch space: "Local checks didn't pass on 09f4b1e … Nothing was pushed." The cause (the checks sandbox refused the space folder under `/private/tmp`, "Operation not permitted") is only in `checks list --json` (F-STA-7). No PR was opened, so none needed closing. |
| Code Review list | issue | Empty with `hosts []` although `doctor` says the GitHub CLI login can be reused. Neither the CLI nor the list says GitHub isn't connected (F-STA-8). |
| Work board | pass | The two spaces show in In progress as "Your turn". Text mode prints JSON (F-COP-5). |
| Linear in Work | not run | Covered by the in-flight `linear-mcp-tracker` branch. The isolated engine had no Linear sign-in, and the owner's Keychain was not used. |
| Editor mode, tabs, Source Control | not run | Covered by the in-flight editor work. The browser renderer has no workbench ("The editor opens in the Strukt app"). Code read only (F-EDI-*). |
| TUI | not run | Out of time budget. Its keymap comes from the same router meta as the CLI, so F-COP-5 and F-SHR-4 apply. |

## 2. Findings

### Security (fix first)

**F-SEC-1. MCP secrets are passed to the agent on its command line.** blocks

- Where: `packages/provider-claude/src/mcp.ts:17-58` builds `mcpServers` with secret header values and secret env values filled in. The Agent SDK passes them as `--mcp-config {…}` to the `claude` process.
- Seen: on the owner's running app, `ps` shows the Linear MCP server's `Authorization: Bearer …` token in the agent process's arguments (value not copied here).
- Why it matters: any process of the user can read another's arguments with `ps`, including the agent's own shell tool. It breaks the rule "secrets only in the Keychain, never in files, logs or transcripts" and the Keychain module's own rule that no secret is ever a process argument.
- Fix: never hand secret values to the agent's argv. Either serve remote servers through a daemon-side MCP proxy (the daemon already hosts `mcp__strukt`) that adds the headers itself, or write the config to a 0600 file in a private folder the sandbox denies to agents and pass its path. Same for stdio `env` secrets: launch them through a small wrapper that reads the Keychain at start. Add a test that no resolved secret appears in the spawned argv.

**F-SEC-2. `STRUKT_HOME` doesn't isolate the Keychain.** confusing

- Where: `apps/daemon/src/keychain.ts:24` (`KEYCHAIN_SERVICE = 'Strukt'` for every data folder), `apps/daemon/src/daemon.ts:357`.
- Why: a dev preview, a perf run or a test home reads and overwrites the real items. Setting a key in a test home replaces the user's real one. With the engine idling out and any CLI command starting it again, a test session falls back to the real Keychain without saying so.
- Fix: scope the service by data folder when `STRUKT_HOME` is set (for example `Strukt (<hash of home>)`), or use the memory store with an explicit `STRUKT_SECRETS=memory`. Say which one is in use in `strukt status`.

### Shared flows to unify

**F-SHR-1. Two different MCP server cards.** confusing (beyond the in-flight status fix)

- Where: `apps/ui/src/work/McpIntegrations.tsx:214` (Settings card) and `apps/ui/src/project/Connections.tsx:418` (project card).
- What: Settings shows category, mapping, Install…, Check again, token renewal and no status pill when connected. The project shows a status pill, command, sign-in, tools, Explore and Make a dashboard, but no Install, Check again, renewal, category or Map to a kind. The in-flight `ServerStatus` component unifies only the status line.
- Why: the same server looks and acts differently, and the fix for a broken server (or mapping a tracker, problem 7) exists in one place only.
- Fix: one `McpServerCard` in `apps/ui/src/mcp/` with slots for where it is shown (app or project). Always the status pill and reason, then the fixes (Install, Sign in, New token, Check again), then actions (Explore, Make a dashboard, Map to a kind, Turn off here, Settings). Delete `codeSpans` duplicated at `Connections.tsx:115` and `McpIntegrations.tsx:199`.

**F-SHR-2. Two different "Add an MCP server" forms.** confusing

- Where: `McpIntegrations.tsx:650` (`CustomServerDialog`: placeholders only, Runs on this Mac, HTTP, SSE, one "Secrets" field) and `Connections.tsx:617` (`AddProjectServer`: labels, Command or URL, no SSE, "Secret names", Run it and add). Plus `ConnectDialog` (`McpIntegrations.tsx:501`) and `ConfirmRepoServer` (`Connections.tsx:525`) for the review step, with different placeholders ("Saved in the Keychain", "Saved to your Keychain only").
- Why: the same server added in two places goes through two experiences, and an SSE server can't be added to a project at all.
- Fix: one `AddMcpServer` flow with steps Define, Review (exact command, warnings, secrets), Connect, and a "Where" choice (This project, saved in `.strukt/mcp.json`, or Every project). Used by Settings, the project, recommendations, Discover, repo confirmations, setup's import and Home's proposal card (F-MIS-3).

**F-SHR-3. Secrets are asked for in five ways.** confusing (sibling of problem 5)

- Where: `ConnectDialog`, `ConfirmRepoServer`, `AddProjectServer`, `RenewSecret` (`McpIntegrations.tsx:353`), `ServerSettings` (`work/ServerSettings.tsx:226-268`), setup's import (`Onboarding.tsx:1233`, "Keys … go to your Keychain").
- Also: a repo entry can run without naming a secret it needs. `harbor`'s `mailer` entry names none, so confirming it starts a server that can't work, and nothing warns.
- Fix: one `SecretField` (label is the secret's name, hint "Kept in your Keychain. The repo only names it.", show and paste, saved state) and one rule for words: "secret" for Keychain values, "environment" only for a project's environments. When the registry or recommendation knows the server's required variables and the entry doesn't name them, the review step says so and offers to add them.

**F-SHR-4. The repo's `.strukt/` config applies in the window but not through the API.** blocks for CLI, TUI and Home

- Where: `apps/ui/src/projects/AddProject.tsx:38-89` merges `found.saved` (names, commands, environments) in the renderer. `projects.add` in core doesn't.
- Seen: `strukt projects add` on `harbor` made Main on `main`, while `.strukt/project.json` says Develop on `develop`. Home's `projects_add` tool would do the same.
- Fix: merge saved config in core's `projects.add` (the window passes only what you changed). Test: CLI and window give the same projects and environments.

**F-SHR-5. Choosing a model is done three ways.** polish

- Where: the shared `ModelPicker` (composer, Home), a plain select for `review.model` without effort (`codereview/ReviewSettings.tsx:75`), and the catalog select for `ai.model` and `ai.effort` in Settings › AI and project AI.
- Fix: use one model-and-effort control everywhere a model is chosen, with the source of the current value ("from app", "this project").

**F-SHR-6. Checking for programs is done three ways.** confusing (sibling of problem 4)

- Where: setup's Requirements, `strukt doctor` (no `npx`, `uvx`, `uv`, `docker`), and the MCP host's missing-command error with Install….
- Fix: one requirement list in `@strukt/shared` (git, CLT, Node, gh, npx, uvx, docker) that setup, doctor, Settings › Setup and health and the MCP card all read, with the same install command and a re-check after install.

**F-SHR-7. Connect a service: three nouns.** polish

- "Integrations" (Settings), "Connections" (project tab, setup step) and `connections` as the Settings section id that shows "Integrations" (`views/Views.tsx:76`). Pick one word for "services Strukt talks to" and use it everywhere, including the CLI (`integrations`, `mcp`).

### Misplaced features

**F-MIS-1. Every dashboard entry point drops into a generic chat.** blocks (problem 6, beyond the project tab)

- Where: `project/dashboards/withAi.ts:22`. Used by the project's New dashboard and Change with AI, Home's Dashboards New dashboard (opens Home's chat on whatever was last discussed, see screenshot 05), Connections' Make a dashboard (`Connections.tsx:262`), and the Overview card's text "Connect an MCP server, then ask for one" (`ProjectOverview.tsx`).
- Fix: a builder panel inside the Dashboards tab (both Home's and the project's), with its own short conversation scoped to "build a dashboard", the Dashboard plan card and a live preview on the right. Make a dashboard from a server opens that panel with the server picked. The Overview card gets a New dashboard button. The generic chats keep a link to it, not the flow.

**F-MIS-2. "Explore this server" also jumps to the project chat.** confusing

- Where: `Connections.tsx:259-261`.
- Fix: open the server's tools in place (the Tools dialog that Settings has, `McpIntegrations.tsx:935`) with an "Ask about these tools" button.

**F-MIS-3. Home and the chats can't act on setup, so they answer in text.** blocks (problem 2 and its siblings)

- Where: `packages/api/src/mcp.ts` marks `add`, `confirmFromRepo`, `signIn`, `setSecret`, `addSecret` as `tier: 'never'`, and `packages/home/src/service.ts:1075` tells the chat to "suggest connecting one". The same holds for signing in to a tracker, linking a tracker to a project, setting a secret and switching a model.
- Fix: a card kind "Set this up" that names the flow and opens the shared UI flow (F-SHR-2, F-SHR-3, tracker linking) with fields prefilled. Secrets are typed into the flow, never into the chat. Give Home a read tool that returns those cards (`setup_propose`).

**F-MIS-4. No "Create ticket".** confusing (problem 8, last item)

- Where: `packages/providers/src/tracker.ts:86-98` has no create. The sample even says "You can link or create one later".
- Fix: add `createItem` to the tracker contract (built-in and MCP-mapped), one Create ticket dialog (tracker picker of connected trackers, team or project, title, description from the selection or the brief) used from the editor, the space header's Link a ticket menu, Work and Home.

### States and copy

**F-STA-1. Counts disagree.** confusing. Needs you (sidebar 1, Home vital 2), Work slots (Home 2/4, Activity and status bar 1/4) and queue (switcher 3, Work 2, Home empty). Derive each from one selector in `apps/ui/src/data/` and say what is counted ("2 cards in 1 space").

**F-STA-2. Empty states without an action.** polish. "Up next is empty." (Home Overview), "No servers added for every project." (Connections), Code Review empty without "Connect GitHub". Each empty state gets the button that fills it.

**F-STA-3. A broken app-wide server is silent outside Settings.** confusing (beyond problem 3). Connections' "From the app" rows (`Connections.tsx:356-394`) show name, category and tools only. `strukt mcp list` shows no reason. Show the shared status pill and reason in both.

**F-STA-4. "Used by: Chat, spaces, Home" is hardcoded** (`Connections.tsx:488`). Show who actually gets it (off in this project, Home off as a feature) or remove the row.

**F-STA-5. Built-in Claude card gives directions in text.** confusing. `work/Integrations.tsx`: "Choose an API key or your Claude CLI login in setup (Settings › Setup and health)." Make it a button that opens that step.

**F-STA-6. Apps with namespaced scripts are skipped silently.** confusing. `packages/core/src/projects/detect.ts:194-201` looks for `dev`, `start`, `serve`, `storybook` only, so `harbor`'s `apps/api` (`api:dev`) and `apps/board` (`board:dev`) aren't offered. Match `*:dev` and `*:start`, and list folders left out with "Add as a project anyway". Also: setup shows `(from harbor)` as a command value for apps, which reads as a command.

**F-STA-7. Failed checks hide their output.** confusing. `prs open` says only "failed. Nothing was pushed." Show the last lines and a "See the run" action (Activity › Runs), here and in the PR panel.

**F-STA-8. Code Review doesn't say the code host isn't connected.** confusing. When no host is connected, the list says so with "Use my GitHub CLI login".

**F-BLK-1. A space opened from an existing branch can't open a PR.** blocks

- Where: space creation with `fromBranch` sets `base` to the same branch; `prs draft` then shows base = head and 0 commits; `prs open` says "There are no commits to open a PR with."
- Fix: base comes from the environment (or the branch's upstream's default) and shows as "Based on" in the space panel, editable. The message names the base and offers "Change the base".

### Consistency (spacing, type, tokens, components)

**F-CON-1. Connections header lays out as a column.** polish. `project/Connections.module.css:12` gives `.info` `flex-direction: column` (shared with `.recList`), so the icon sits alone and Add MCP server stretches full width. `.info` should be a row like `.rec`.

**F-CON-2. Card action rows wrap unevenly.** polish. A project server card without "Turn off for …" pushes Settings to its own line (screenshot 11). Use one action row with an overflow menu.

**F-CON-3. Button weights differ for the same role.** polish. Recommendations: primary "Connect" (Settings) vs primary "Connect…" (project, Discover outline). Header main action: primary "New brief" (Work) vs outline "Add by link" (Code Review) vs ghost "New space" (project).

**F-CON-4. Sidebar group labels.** polish (beyond problem 9). By state, labels are mixed case and close to row size, unlike the uppercase "ALL PROJECTS" label. Use the 11.5 px uppercase label style for every sidebar group heading.

**F-CON-5. Same action, different names.** polish. Refresh (Work) vs Check now (Code Review). Dismiss (recommendations) vs Not for me (repo servers). "Add MCP server" (buttons) vs "Add an MCP server" (dialog and docs).

**F-CON-6. Status bar's left item always says Home.** polish. Shows "Home" on every view outside a space (`shell/StatusBar.tsx`). Show the current view or nothing.

**F-CON-7. Two composers.** polish. Home and project chat: chips, "Actions ask before they run", "34% context". Space: model, attach, `/`, ring with "18%". One `Composer` with slots, the same context meter and the same model picker.

**F-CON-8. Card header links.** polish. Project Overview uses "details ›", "open ›", "Open" and "Edit" for the same kind of link. One link style and verb per meaning.

### Copy

**F-COP-1.** Status words: Work shows the tracker's "In Progress" and "In Review" next to Strukt's "In review". Show the tracker's word in the item's tracker chip only, and Strukt's words for columns and pills.

**F-COP-2.** "Connect" vs "Connect…": an ellipsis means a dialog follows. Both open a review, so both get "Connect…".

**F-COP-3.** Work's header "New brief" while the shortcut, menu and docs say "Add to Up next".

**F-COP-4.** Settings' Add an MCP server has only placeholders ("Name, like Jira"), which disappear as you type. Add labels, as the project form has.

**F-COP-5.** CLI text mode prints raw JSON for nested values (`ai timeline`, `mcp project`, `repo-config status`, `work board`, `code-review list`). Render nested lists as tables or short lines; keep JSON for `--json`.

### Performance

- Tab switching delay in the editor is in flight (problem 8). Not measured here.
- The engine idles out after its idle timeout even while the CLI is in use between commands, then starts again on the next command. Fine for users, but each start reads the Keychain again (see F-SEC-2).

### Editor integration (beyond the in-flight work)

- **F-EDI-1.** The workbench's Source Control shows the repo and its `strukt/config-*` worktrees as separate repos (problem 8). On the owner's Mac, `harbor` also has `strukt/config`, `strukt/config-2` and `strukt/config-3` branches, one with a worktree under the app's data folder, left by Commit `.strukt/` changes. Clean up config branches and worktrees after they merge or are abandoned, and hide worktrees that aren't the space's own from the workbench's SCM.
- **F-EDI-2.** Create ticket: see F-MIS-4.

## 3. Shared-flow map

| Flow                         | Where it is today                                                                                                                          | One shared flow                                                                         | Its one behavior                                                                                                                          |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Add an MCP server            | Settings `CustomServerDialog`, project `AddProjectServer`, Discover `ConnectDialog`, recommendations (both pages), setup import, Home text | `AddMcpServer` (Define, Review, Secrets, Connect; Where: this project or every project) | Shows exactly what runs, takes secrets with `SecretField`, writes to `.strukt/mcp.json` or the app, checks once, lands on the shared card |
| Confirm a repo server        | project `ConfirmRepoServer`                                                                                                                | Same flow, starting at Review                                                           | Same review, with "From the repo" warning and the hash check                                                                              |
| Server card and status       | `McpCard`, `ServerCard`, From the app rows, `mcp list`                                                                                     | `McpServerCard` + `ServerStatus`                                                        | Status pill with reason, the fix button, then actions                                                                                     |
| Set or renew a secret        | `ConnectDialog`, `ConfirmRepoServer`, `AddProjectServer`, `RenewSecret`, `ServerSettings`, setup                                           | `SecretField`                                                                           | One label, one hint, Keychain only, "secret" never "env variable"                                                                         |
| Sign in (OAuth)              | `SignIn` in both cards, Linear card, setup                                                                                                 | `SignIn` (already shared), always shown from the card's fix slot                        | Same link, copy link, finish by pasting                                                                                                   |
| Connect a built-in service   | Settings › Integrations cards, setup Connections (same cards)                                                                              | Keep the shared cards; Claude's card gets a real button                                 | Each card has its own connect action                                                                                                      |
| Link a tracker to a project  | Project settings › Work items, MCP Map to a kind (Settings only), Work's Sources                                                           | `TrackerLink` (pick tracker, built-in or MCP-mapped, then prefixes and statuses)        | A mapped MCP tracker is offered wherever a tracker is                                                                                     |
| Create a ticket              | none                                                                                                                                       | `CreateTicket` dialog                                                                   | Pick from connected trackers                                                                                                              |
| Choose a model               | `ModelPicker`, review select, settings catalog                                                                                             | `ModelPicker` with effort                                                               | Shows where the value comes from                                                                                                          |
| Program requirements         | setup, `doctor`, MCP missing-command                                                                                                       | one requirement list                                                                    | Same check, install command, re-check                                                                                                     |
| Project config from the repo | `AddProject` renderer merge                                                                                                                | core `projects.add`                                                                     | Same result from window, CLI, TUI and Home                                                                                                |
| Build a dashboard            | project chat, Home chat                                                                                                                    | Dashboards builder panel                                                                | Scoped conversation, plan card, preview                                                                                                   |
| AI proposes setup            | text answers                                                                                                                               | "Set this up" card                                                                      | Opens the shared flow prefilled                                                                                                           |

## 4. Fix plan

Each package touches its own files, so they can run in parallel. Packages that change a screen's look update the mock first (a skill at the time, since retired with the mock, ADR 0030).

**WP1. Secrets out of argv, Keychain per data folder.** (security, no mock)

- Scope: F-SEC-1, F-SEC-2.
- Files: `packages/provider-claude/src/mcp.ts`, `packages/provider-claude/src/provider.ts`, `apps/daemon/src/keychain.ts`, `apps/daemon/src/daemon.ts`, `apps/cli` status output.
- Accept: a test spawns a session with a secret header and env secret and asserts neither value is in the child's argv; a test home doesn't read or write the default Keychain service; `strukt status` names the secret store.

**WP2. Shared MCP components.** (mock first: one card, one add flow)

- Scope: F-SHR-1, F-SHR-2, F-SHR-3, F-STA-3, F-STA-4, F-CON-1, F-CON-2, F-COP-2, F-COP-4, the MCP part of F-CON-5. Build on the in-flight `ServerStatus`.
- Files: new `apps/ui/src/mcp/` (`McpServerCard`, `AddMcpServer`, `SecretField`), `apps/ui/src/work/McpIntegrations.tsx`, `apps/ui/src/work/ServerSettings.tsx`, `apps/ui/src/project/Connections.tsx`, `apps/ui/src/project/Connections.module.css`, `apps/ui/src/setup/Onboarding.tsx` (MCP step only).
- Accept: the same server shows the same card in Settings and on the project; adding from either place runs the same steps; SSE works for a project; a missing-secret entry warns at review; jsdom test renders both pages with one component.

**WP3. Dashboard builder in the Dashboards tab.** (mock first)

- Scope: F-MIS-1, F-MIS-2.
- Files: `apps/ui/src/project/dashboards/` (new `Builder.tsx`, `withAi.ts`, `Dashboards.tsx`), `apps/ui/src/project/ProjectOverview.tsx` (Dashboards card only), `packages/home/src/service.ts` (dashboard prompts), `docs/user/dashboards.md`.
- Accept: New dashboard, Change with AI and Make a dashboard open the builder in the tab with the right server; Home's Dashboards doesn't switch to Home's chat; motion 0.14–0.24 s; Explore this server opens the tools in place.

**WP4. Setup cards from the AI, and Create ticket.** (mock first: the card)

- Scope: F-MIS-3, F-MIS-4.
- Files: `packages/api/src/mcp.ts` (meta only), new `packages/api/src/setupProposals.ts`, `packages/home/src/instructions.ts`, `apps/ui/src/home/HomeCards.tsx`, `packages/providers/src/tracker.ts`, `packages/provider-linear/`, `packages/provider-mcp/src/tracker.ts` (create mapping), new `apps/ui/src/work/CreateTicket.tsx`.
- Accept: asked to add a server, Home shows a card that opens the shared flow; a test asserts no secret value ever reaches the chat; Create ticket lists only connected trackers and creates in the one picked (contract test with the fake tracker).
- Depends on WP2's `AddMcpServer` export; build the card against its props.

**WP5. Engine consistency: projects, spaces, checks.**

- Scope: F-SHR-4, F-SHR-6, F-STA-6, F-STA-7, F-BLK-1.
- Files: `packages/core/src/projects/` (`detect.ts`, add), `packages/core/src/spaces*` (base for `fromBranch`), `packages/shared/src/requirements.ts` (new), `apps/cli` doctor, checks result text in `packages/api/src/prs.ts`.
- Accept: CLI and window add the same environments from `.strukt/project.json`; `apps/api` with `api:dev` is offered; `doctor` lists npx and uvx; a space from an existing branch opens a PR against its environment's base; a failed check message includes its last lines.

**WP6. Shell counts, status bar, sidebar labels, composers.** (mock check)

- Scope: F-STA-1, F-STA-2, F-CON-3, F-CON-5 (non-MCP), F-CON-6, F-CON-7, F-CON-8, F-COP-1, F-COP-3, F-SHR-5, F-SHR-7, F-STA-5, F-STA-8.
- Files: `apps/ui/src/shell/StatusBar.tsx`, `apps/ui/src/home/` (Overview, composer), `apps/ui/src/ai/Composer.tsx`, `apps/ui/src/work/WorkView.tsx`, `apps/ui/src/codereview/CodeReview.tsx` (header), `apps/ui/src/codereview/ReviewSettings.tsx`, `apps/ui/src/work/Integrations.tsx` (Claude card), `apps/ui/src/project/ProjectOverview.tsx` (links only; coordinate with WP3 on the Dashboards card), `apps/ui/src/views/Views.tsx`.
- Not the sidebar group heading itself: that's in the in-flight problem 9 work.
- Accept: one selector per count, used by sidebar, status bar, Home and Activity; every empty state has its action; one composer component for Home, project chat and spaces.

**WP7. CLI text output.**

- Scope: F-COP-5, and `mcp list` showing the reason.
- Files: `apps/cli/src/` output formatting only.
- Accept: no command's text mode prints a JSON object or array; `--json` unchanged; snapshot tests per command.

## 5. Screenshots

All in `/private/tmp/claude-501/-Users-ianwelerson-Workspace-strukt/97cee104-72b8-4475-a8b2-9b10e798b703/scratchpad/review-shots/`:

- `01-space-editor-sample.jpg`: a space in Editor mode on sample data.
- `02-home-chat-sidebar-by-state.jpg`: sidebar by state (F-CON-4), Home composer (F-CON-7).
- `03-home-overview-counts.jpg`: Needs you 2 and Work slots 2/4 against the sidebar and status bar (F-STA-1), empty Up next (F-STA-2).
- `04-home-dashboards.jpg`: Home's Dashboards.
- `05-home-new-dashboard-opens-chat.jpg`: New dashboard on Home lands in an unrelated chat (F-MIS-1).
- `06-work-board.jpg`: mixed status casing, "New brief" (F-COP-1, F-COP-3).
- `07-code-review.jpg`: Code Review header actions (F-CON-3, F-CON-5).
- `08-activity.jpg`: Work slots 1/4 (F-STA-1).
- `09-project-overview.jpg`: card links (F-CON-8), Dashboards card text (F-MIS-1).
- `10-project-dashboards.jpg`: project Dashboards.
- `11-project-connections.jpg`: column header (F-CON-1), uneven action rows (F-CON-2), From the app without status (F-STA-3).
- `12-make-a-dashboard-opens-project-chat.jpg`: Make a dashboard lands in the project chat (F-MIS-1).
- `13-project-chat-composer.png`: the chat composer (F-CON-7).
- `14-settings-integrations.jpg`, `15-settings-integrations-mcp.jpg`: the Settings MCP card next to the project's (F-SHR-1), Claude card text (F-STA-5).
- `16-settings-add-mcp-dialog.jpg`: placeholder-only form (F-SHR-2, F-COP-4).

## 6. What was left behind

- `harbor` branches `strukt-review/2026-11-08` (one docs commit, `77d4a1c`) and `strukt-review/2026-11-08-pr` (one docs commit, `09f4b1e`), both from `develop`. Neither was pushed. No PR was opened.
- Nothing else in `harbor` changed: `.strukt/` and the owner's checkout and worktrees are untouched.
