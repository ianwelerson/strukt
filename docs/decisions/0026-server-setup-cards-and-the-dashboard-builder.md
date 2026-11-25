# 0026: One server state, setup cards, and the dashboard builder in the Dashboards tab

Status: accepted on 8 November 2026 (D18.7, D18.2). Changes how ADR 0014 and ADR 0017 start building a dashboard, and how chats help set up MCP servers.

## Decision

1. **One state for each MCP server.** `serverState` in `@strukt/shared` turns a server's status, error, switches and repo state into a label, a plain reason and one fix (install uv or Node.js, add a missing key, sign in, check again, turn on, review the repo entry). Settings › Integrations, the project's Connections and Overview, dashboards and the chats' cards all show it. A server that isn't added gets "Needs the … MCP server" with Review and add (its repo entry) or Add server (the MCP Registry).
2. **Programs are found fresh.** Each start of a server looks its program up again on the PATH and the usual folders (Homebrew, `~/.local/bin`, nvm, Volta), and reads the login shell's PATH again when it isn't there. A server whose program is on this Mac now never shows "not installed". After the Terminal install, the window checks the server again when it is back in front.
3. **Missing secrets are named.** A server missing Keychain secrets fails with the names (`needsSecretsText`), so the fix asks for exactly those, with one line on why and that it isn't a project variable. A repo entry that leaves out a secret the MCP Registry says the server needs is flagged at review, and the value is added to the entry by name.
4. **One card and one add flow.** `apps/ui/src/mcp/` holds `McpServerCard`, `AddMcpServer` (Define, Review, Connect, with a Where choice and SSE for projects) and `SecretField`. Settings and Connections use them.
5. **Chats set up with cards, never steps.** The chats get `server_states`, `propose_server` (an Add server card running Strukt's add flow, or the fix of a server that isn't ready), `ask_secret` (a Keychain field) and `offer_choices` (option cards and chips). Secrets typed on a card go to the Keychain and are never kept with the card. Their instructions forbid install steps and calling a secret an environment variable.
6. **The dashboard builder is its own chat in the Dashboards tab.** `dashboardChat.*` runs a chat per project (and one for Home's app dashboards) with its own chapters and session, so it works while the project chat is busy. Every way into building a dashboard opens it in the tab: New dashboard, Change with AI, Make a dashboard, the overview's card and Home's Dashboards. Steps: servers, pick, plan. It closes back to the dashboard it built. Dashboards whose server isn't added mark their sources `needs_server` instead of looking loaded.

## Why

- The same server said "Not answering" in one place and why in another. One state removes the gap.
- Setup steps in a chat can't be followed reliably and invite secrets into transcripts. Cards run the real flow and ask first.
- Building a dashboard in the project chat mixed it with unrelated talk and blocked it while the chat was busy.

## Consequences

- Home actions gain the kinds `add_server`, `server_secret` and `choose` (no migration: the column has no check).
- The Dashboard plan card works the same in the builder and in the chats.

## Amendment, 8 November 2026 (decision 6, provisional)

- A dashboard whose server isn't added leads with the owner's words, from the user's side: **Connect Resend to view this dashboard.** Its buttons stay as above: **Review and add** for the repo's entry, **Add server…** from the MCP Registry. Its widgets say the same and offer **Connect Resend**, which runs the banner's button. Badges and chat cards keep "Needs the Resend MCP server".
- Every other way a source can fail reads as one reason and one fix (`sourceProblem` in `@strukt/shared`): sign-in expired, key turned down, access missing, not answering, too slow, rate limited, an answer in another shape, calls to confirm, a tool another version lacks. A widget never shows the raw error. The raw error stays on the source for Activity and the command line.
- A widget whose sources never gave rows shows none, so a count can't read as a real 0.
