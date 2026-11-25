# 0028: API sources, served as their own internal servers

Status: accepted provisionally on 8 November 2026 (WS4b, owner decision 5, Option B). The owner may still pick Option A or allow a project's own `localhost` API.

## Decision

1. **An API source is its own concept for people.** It has its own name (**API source**), its own add flow (**Add API source**, beside **Add MCP server** in Settings › Connections and on a project's Connections tab) and its own list (**API sources**). It reads an HTTP API that has no MCP server, for dashboards.
2. **Under the hood, each one is an internal MCP server.** Its config is a third kind next to `stdio` and `http`/`sse`: `transport: "api"`, with the URL, method, auth, headers, query, a JSON body, timeout, pagination and a default refresh. The MCP host serves it in its own process with one tool, `fetch`. No program runs and no MCP session opens. Approvals, states, `needs_server`, the confirm per Mac, the builder, dashboards and the server card work for it unchanged. There is one connection system and one dashboard engine.
3. **Where they live.** Next to the servers: a project's in the repo's `.strukt/mcp.json` under `api`, app-wide ones in the app's list. The entry names secrets only, as `{ "secret": true }`, and the values go to the Keychain, one entry per secret (`mcp.<id>.header.<name>`, `mcp.<id>.query.<name>`, `mcp.<id>.basic.password`). The `.strukt/` secret check covers the entry's headers, query, address, user name and body.
4. **Auth is several fields, never one token field.** None, a bearer token, a named header, basic auth (a user name and a password) or a query key. Any header and any query parameter can also be secret, so one source can send three secrets at once.
5. **GET counts as read-only. Other methods ask first.** A GET source's tool is marked `readOnlyHint: true`. Any other method is left unmarked, so a dashboard calls it only after you allow the exact call, and Strukt never samples it to check it or to discover its fields.
6. **The outbound guard** (`packages/shared/src/netGuard.ts`) checks the address, every redirect and every next page: `http:` and `https:` only, no user name or password in the URL, and every address the name resolves to must be public. Loopback, private, link-local (where cloud metadata lives), CGNAT, multicast, reserved and documentation ranges are refused, for IPv4 and IPv6, and IPv6 forms that carry an IPv4 address are judged by it. The connection goes to the address the guard checked (the lookup is pinned), so a name can't answer public first and private next. A key never goes to another host: a redirect or next page to another origin is refused when the source has a secret.
7. **Limits.** A 30 s timeout by default (1 to 120 s), at most 5 MB read per call before parsing, all pages together, at most 5 pages by default and 20 at most, and 30 requests a minute per source. A `429` with `Retry-After` makes the source wait that long. Failures say what happened in words the dashboard's fallback states read: a turned-down key (`401`, `403`) marks the source as needing a new key, a timeout or a `5xx` as not answering, anything else is the call's own error.
8. **Agents call an API source through Strukt, never with its key** (amended 8 November 2026, WS7, owner answer 18). An API source is still never one of a session's MCP servers. Instead each one is a tool Strukt runs in its own process, `api_<id>` in the session's `strukt` tools, with the reach of servers: a project's source in that project's spaces and project chat, app-wide ones everywhere and in Home. The agent passes plain query values. The engine reads the key from the Keychain, makes the call through the host's connection (the same guard, limits and redaction as dashboards) and answers with every secret value taken out, even when the API echoes it. The key is never in the agent's environment, arguments, piped config or transcript. GET runs at once. Any other method asks first: an approval card in the space's Needs you, or a confirmation card in Home and the project chat that runs `mcp.callApi` once you confirm. Declined, nothing is sent. A source that is off, turned down or out of reach isn't offered, and a call to it is refused. Agents also still see an API source's fields and rows through the builder (`mcp.discover`, `dashboardBuilder.sample`).
9. **Discovery samples once and saves nothing.** `mcp.discover` calls a GET source once and says where its rows are, each field's path and type, its numbers and dimensions, or why there is nothing to chart (not JSON, an empty body, an empty list, no fields).
10. **Connecting tries a GET once,** so a wrong address or key shows on the card right away.

## Why

- The owner wants API sources independent of MCP for people, and no parallel systems in the code. Serving each one as a server keeps both: its own name and list, with the approvals, states, sharing and builder already proven for servers.
- Keys that never leave Strukt can't leak through an agent, a transcript or a session's environment. Serving the call from the engine (decision 8) lets agents use an API source without giving that up.
- Checking every resolved address, and connecting only to the one checked, is what stops a dashboard from reaching this Mac, the local network or a cloud metadata service through a name or a redirect.

## Consequences

- `mcp_servers.transport` gains `api` (no migration: the column has no check).
- A dashboard source for an API source is an ordinary source: `server` is the source's id, `tool` is `fetch`, `args` is `{ "query": { … } }` for plain query values like a range. Secret parameters and the sign-in can't be set from a dashboard.
- Paginated results arrive as `{ "items": [...], "pages": n }` (with `"more": true` when there were more pages than the cap), so a source reads them at `$.items`.
- `localhost` and private-network APIs can't be used. Owner question: allow a project's own `localhost` API after a confirm?
- Only JSON is read for charts. Text and CSV answers show as nothing to chart.
- The engine soak doesn't cover API sources yet: the packaged app would need a public endpoint (WS5).
