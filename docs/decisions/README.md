# Decisions

Short records of decisions that shape Strukt. Add one when a decision changes the plan or will surprise a future contributor.

Name files `NNNN-short-title.md`. Each one has a status line, then the decision, why it was made and its consequences.

| #                                                               | Decision                                                                                                                                       |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| [0001](0001-monorepo.md)                                        | One monorepo for the app, the site and shared packages                                                                                         |
| [0002](0002-optional-features-briefs-manual-starts.md)          | Optional features, briefs in the queue, manual starts that never wait                                                                          |
| [0003](0003-agent-guard-allowlist-and-sandbox.md)               | The agent guard is an allowlist plus an OS sandbox                                                                                             |
| [0004](0004-editor-frame.md)                                    | The editor frame is an iframe on a per-space origin, backed by a pinned VSCodium REH                                                           |
| [0005](0005-governor-process-groups.md)                         | What the memory governor may touch, and when                                                                                                   |
| [0006](0006-mcp-host-and-skills.md)                             | Strukt is the MCP host; skills reach sessions as a plugin                                                                                      |
| [0007](0007-workflows-requirements-and-prs.md)                  | Workflows, requirements and what Strukt does on a PR by itself                                                                                 |
| [0008](0008-code-review-checkouts-and-posting.md)               | Code Review checkouts, review sessions and posting                                                                                             |
| [0009](0009-travel-mode-and-outbox.md)                          | Travel mode, the Outbox and usage limits                                                                                                       |
| [0010](0010-verification-requirements-and-evidence.md)          | Verification requirements pass only on the commit's own preview; evidence never on a branch                                                    |
| [0011](0011-home-tools-cards-and-briefs.md)                     | Home's tools come from the router; confirm tools only make cards                                                                               |
| [0012](0012-layered-settings.md)                                | Settings layer app < project < space, and move up from where they are set                                                                      |
| [0013](0013-ai-panel-extras-memory-layers-and-frame-origins.md) | Ask tabs, slash commands, memory layers in the core, Linear OAuth and frame origins                                                            |
| [0014](0014-project-page-and-project-chat.md)                   | The project page and the project chat                                                                                                          |
| [0015](0015-strukt-folder-and-project-mcp.md)                   | One `.strukt/` per repo, space notes in `local/`, and project MCP servers                                                                      |
| [0016](0016-releases-signing-and-version-handshake.md)          | Releases as drafts, signing from secrets, updates only when signed, version handshake                                                          |
| [0017](0017-reading-dashboard-sources-with-ai.md)               | Reading a dashboard source with AI, only when its result changed                                                                               |
| [0018](0018-notifications-while-the-app-is-closed.md)           | The daemon notifies through the app binary while the app is closed, never both                                                                 |
| [0019](0019-service-logos-and-mcp-favicons.md)                  | Service logos from simple-icons; MCP servers' favicons found by the daemon                                                                     |
| [0020](0020-claude-through-the-claude-cli.md)                   | Claude through your API key or the Claude CLI you are signed in to                                                                             |
| [0021](0021-releases-check-and-publish-themselves.md)           | Releases check their builds; test versions publish themselves                                                                                  |
| [0022](0022-downloads-and-updates-on-cloudflare.md)             | Downloads and updates from R2 through a Worker that counts them                                                                                |
| [0023](0023-notification-clicks-carry-their-route.md)           | Notifications carry their route, so every click opens its screen                                                                               |
| [0024](0024-engine-helper-and-runasnode-off.md)                 | The engine runs as its own helper, so the app ships with RunAsNode off                                                                         |
| [0025](0025-updates-for-unsigned-builds.md)                     | Unsigned test builds download, check and install their updates themselves                                                                      |
| [0026](0026-server-setup-cards-and-the-dashboard-builder.md)    | One server state, setup cards in chats, and the dashboard builder in the Dashboards tab                                                        |
| [0027](0027-setup-cards-and-tiers.md)                           | Setup cards in chats, and the tiers that decide what asks first                                                                                |
| [0028](0028-api-sources.md)                                     | API sources, each served as its own internal server, behind the outbound guard                                                                 |
| [0029](0029-dashboard-range-and-filter-bar.md)                  | A range and filter bar on dashboards, your choice kept on your Mac                                                                             |
| [0030](0030-the-app-is-the-ui-reference.md)                     | The app is the UI reference, and the mock is retired                                                                                           |
| [0031](0031-the-website-on-cloudflare.md)                       | Site and analytics on Cloudflare, downloads also seen as page views, logo on sign-in screens                                                   |
| [0032](0032-sharing-dashboards.md)                              | Structural dashboard changes go in a space, and Home's dashboards can be shared in a repo                                                      |
| [0033](0033-local-diagnostics.md)                               | Local diagnostics, off by default, and a Claude session that maps them                                                                         |
| [0034](0034-experimental-integrations.md)                       | Experimental integrations: off by default, never Ready, only where they are safe                                                               |
| [0035](0035-editor-optional-per-project.md)                     | The editor is optional per project: Auto, On or Off                                                                                            |
| [0036](0036-one-theme-for-the-app-and-editors.md)               | One theme for the app and every editor, set in Settings › Appearance                                                                           |
| [0037](0037-releases-built-on-the-owners-mac.md)                | Releases are built on the owner's Mac for now, with the GitHub builds off                                                                      |
| [0038](0038-pace-work-by-memory-and-priority-spaces.md)         | Pace work by memory can be turned off, and priority spaces take a free slot first                                                              |
| [0039](0039-automatic-model-choice.md)                          | Automatic model choice: each kind of work starts on the model tier and effort that fits it                                                     |
| [0040](0040-official-mcp-servers-first.md)                      | Official MCP servers first: a checked list, registry ownership and a docs lookup you agree to                                                  |
| [0041](0041-dashboard-suggestions-one-view-per-data.md)         | Dashboard suggestions: survey every tool, one view per piece of data, comparisons as their own views                                           |
| [0042](0042-mcp-keys-from-project-env.md)                       | MCP keys from a project's env files are copied once to the Keychain after you confirm, never read live                                         |
| [0043](0043-calls-end-on-time.md)                               | Calls end on time: timeouts, a stop at sleep or a dropped connection, one retry once back                                                      |
| [0044](0044-the-config-space.md)                                | One config space per repo collects its .strukt/ changes, watched while open                                                                    |
| [0045](0045-host-tools-over-mcp-for-other-agents.md)            | Other agents get Strukt's tools over a per-session MCP endpoint, their state protected and skills where they read them                         |
| [0046](0046-text-generators-and-prices.md)                      | Text generators for small calls on any chat completions endpoint, and prices from a public list                                                |
| [0047](0047-several-claude-accounts.md)                         | Several Claude accounts: a provider each, with its own Claude Code folder and sign-in                                                          |
| [0048](0048-edit-and-resend.md)                                 | Edit and resend continues from a fork, keeps the earlier attempt, and reverts files only when asked                                            |
| [0049](0049-agents-through-the-agent-client-protocol.md)        | Agents through the Agent Client Protocol: one provider on the official SDK, the requirement for permissions and client methods, local commands |
| [0050](0050-acp-terminal-sign-in.md)                            | An ACP agent signs in with its own command in Terminal, outside the sandbox, after a confirm                                                   |
| [0051](0051-agents-fetch-over-ssh-and-push-through-a-tool.md)   | Agents fetch over ssh and push through a tool                                                                                                  |
| [0052](0052-always-allow-per-project.md)                        | Always allow, per project, on this Mac                                                                                                         |
| [0053](0053-space-terminal.md)                                  | The space's terminal is the editor's                                                                                                           |
| [0054](0054-remove-a-project-and-logos-from-the-repo.md)        | Removing a project forgets it, and a logo is a path in the repo                                                                                |
| [0055](0055-structured-workflow-editor.md)                      | Workflows are edited step by step, checked by one shared schema                                                                                |
| [0056](0056-agent-shell-like-your-terminal.md)                  | An agent's shell works like your terminal                                                                                                      |
| [0057](0057-agent-parity-hooks-run-and-editor.md)               | Git hooks run in spaces, and the agent reads the Run and the editor                                                                            |
| [0058](0058-space-autonomy-levels.md)                           | Each space has an approval level: Ask often, Ask for risky or Don't ask                                                                        |
| [0059](0059-remote-access-and-ios-app.md)                       | Remote access is optional, uses Supabase, and encrypts end to end for the iPhone app                                                           |
| [0060](0060-apple-silicon-only.md)                              | Strukt ships for Apple silicon only. 0.9.0-alpha.15 is the last Intel release                                                                  |
| [0061](0061-code-mode-for-mcp-tools.md)                         | Agents can reach MCP tools through code in a sandbox (experimental)                                                                            |
| [0062](0062-calmer-ui.md)                                       | A calmer window, from the redesign                                                                                                             |
| [0063](0063-new-pr-iterations.md)                               | A new iteration gets a new PR on a new branch                                                                                                  |
| [0064](0064-terminal-dock.md)                                   | The space's terminal is a dock beside the chat, run by the engine                                                                              |
| [0065](0065-developer-and-vibe-coder.md)                        | Developer and Vibe coder modes, and a code complexity level                                                                                    |
| [0066](0066-project-folders.md)                                 | Projects can live in different folders, with the code folder as the default for new ones                                                       |
| [0067](0067-scheduled-and-triggered-briefs.md)                  | Briefs can add themselves to the queue on a schedule or an event Strukt already records                                                        |
| [0068](0068-strukt-as-an-mcp-server.md)                         | Agents outside Strukt can list, read and message spaces over MCP, off by default, under Home's tiers                                           |
| [0069](0069-window-v3-frame.md)                                 | Window v3: no title bar, one 48 px bar per screen, the rail and a sheet below 1,180 px, one set of state words                                 |
