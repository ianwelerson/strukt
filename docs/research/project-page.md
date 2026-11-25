# Project page, project chat, project MCP and dashboards

Research and design notes, 5 November 2026. Nothing here is built yet. The UI mock of the time (since retired, ADR 0030)
drew every screen described below on the project page, reached by clicking a project in the sidebar.

## What the owner asked for

Clicking a project in the sidebar opens a project page:

1. **Overview:** models used, AI usage (cost and tokens, by model and over time), spaces and their
   states, environments, workflows, references and context, connected integrations, and a clear
   way into the project's settings.
2. **Project chat:** Home scoped to one project. Create spaces, get project info, ask questions.
3. **MCP connections per project**, with the recommendations Strukt already makes (D13 reads each
   repo's dependencies, config files and `.env.example`).
4. **Dashboards from MCP servers:** after a server is connected, an agent reads its tools and asks
   what you want to see; you ask for a dashboard (one server or several); Strukt builds it and keeps
   it up to date by itself.

Later clarifications folded in:

- A project's MCP servers are ordinary MCP servers for that project: the project chat, every
  space of the project, and Home when it works on that project all get them. Dashboards are one
  feature on top, not the reason servers exist.
- Dashboards are built from a **component library** Strukt defines and documents with typed
  props. The AI picks components and fills props; it never writes UI code.
- A dashboard can be changed by asking ("add a chart of bounces per week") or by hand (move,
  resize, change a widget's source, props or refresh).
- **Project configuration is committable**: a `.strukt/` folder in the repo holds settings,
  workflows, MCP server definitions (no secrets) and dashboard specs. Usage, costs, metrics,
  caches and other runtime data never go there.
- **Everything is generic.** No code path knows Vercel, Resend, Better Stack or any other service.
  Recommendations come from repo signals plus the MCP Registry; dashboards come from what each
  server's tools return.

## What exists today (grounding)

| Piece             | Where                                                                          | What it gives the project page                                                                                                                                                                | Gap                                                                                                                                                                                                                                                                                  |
| ----------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Usage per project | `packages/core/src/activity/usage.ts` (D15.3), `calls` table                   | `report()` returns `byProject`, `byModel`, `bySpace`, `own` for today, 7 or 30 days. A space's turns join `spaces.projectId`.                                                                 | No per-project time series (calls are bucketed per period, not per day) and `byModel` is not split per project. Both are a `GROUP BY` on the same rows: add `projectId` and `day` to the query. Home's and Code Review's calls have no project.                                      |
| MCP host          | `packages/provider-mcp/src/host.ts`, `connect.ts`, `mcp_servers` table (D13.1) | Add, confirm, secrets in the Keychain (`mcp.<server>.<NAME>`), list tools, call tools, status, `agentServers()` for sessions. `callTool` already returns `structuredContent` as `structured`. | Servers are app-wide (no project scope). `listTools()` keeps only name, description and input schema: it drops `title`, `annotations` and `outputSchema`. No resources. No OAuth for remote servers (a token in a header only).                                                      |
| Recommendations   | `packages/provider-mcp/src/recommend.ts` (D13.3)                               | `SERVICE_SIGNALS` maps dependencies, env names and files to a registry search, with evidence ("Found `resend` in packages/email…"). Dismissals are stored.                                    | Runs over every project's repo root, not per app folder. The signal table is a list of examples; it stays data (see "Generic by design").                                                                                                                                            |
| Home tools        | `packages/home/src/tools.ts`, `snapshot.ts` (D12, ADR 0011)                    | Router procedures as tools by tier; confirm cards; `start_work`, `ask_space`, `remember`; a snapshot per message.                                                                             | Snapshot and tools are not scopable to a project.                                                                                                                                                                                                                                    |
| Project config    | plan "Where config lives"; `d17-onboarding-settings` (ADR 0012)                | Layered settings app < project < space in the `settings` table; editor layers in `editor/layers/`. The plan already names `.strukt/project.json` for "Move to repo".                          | Nothing writes `.strukt/project.json` yet. Spaces put **the whole** `.strukt/` in `info/exclude` (`packages/core/src/spaces/create.ts`), which is shared by every worktree of the repo, so committed config there would be ignored by git in new checkouts until the layout changes. |
| Agent guard       | `packages/policy/src/rules.ts`                                                 | `.strukt` and `.strukt/rules*` are protected paths: agents cannot write them.                                                                                                                 | Good as is: committed config changes only through Strukt's own UI.                                                                                                                                                                                                                   |

## MCP specification facts

Current spec: **2025-11-25** (modelcontextprotocol.io/specification/2025-11-25). The installed SDK
is `@modelcontextprotocol/sdk` **1.32.2**: `LATEST_PROTOCOL_VERSION = '2025-11-25'`, and it still
negotiates `2025-06-18`, `2025-03-26`, `2024-11-05` and `2024-10-07`.

| Feature                                                                                              | Spec                                                                                                                                                                                                                                                       | SDK 1.32.2                                                                                                                                         | What it means here                                                                                                                                                                           |
| ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tool annotations: `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`, plus `title` | Since 2025-03-26. "Clients **MUST** consider tool annotations to be untrusted unless they come from trusted servers."                                                                                                                                      | `ToolAnnotationsSchema` in `types.ts`; `listTools()` returns them.                                                                                 | The refresh rule can use `readOnlyHint`, but only as a hint from a server you confirmed, and never alone (see "Which calls may refresh"). Strukt's `connect.ts` must keep the field.         |
| `outputSchema` and `structuredContent`                                                               | Since 2025-06-18. With an output schema, "Servers **MUST** provide structured results that conform to this schema" and "Clients **SHOULD** validate". A tool returning structured content "SHOULD also return the serialized JSON in a TextContent block". | `Client.callTool` validates `structuredContent` against the tool's `outputSchema` automatically and errors when a tool with a schema returns none. | Best case for dashboards: a typed result the extraction rule can be checked against before it ever runs.                                                                                     |
| `resource_link` and embedded resources in tool results                                               | Since 2025-06-18.                                                                                                                                                                                                                                          | Types present.                                                                                                                                     | A tool can hand back a link to fetch or subscribe to.                                                                                                                                        |
| Resources, `resources/subscribe`, `notifications/resources/updated`, templates, `listChanged`        | Since 2024-11-05; both `subscribe` and `listChanged` are optional capabilities.                                                                                                                                                                            | `listResources`, `listResourceTemplates`, `readResource`, `subscribeResource`, `unsubscribeResource`.                                              | A source can be a resource. When the server declares `resources.subscribe`, the daemon refreshes on the notification instead of polling. Few servers offer it, so polling stays the default. |
| `tools/list_changed`                                                                                 | Since 2024-11-05.                                                                                                                                                                                                                                          | Supported.                                                                                                                                         | When a server's tools change, Strukt re-lists and re-checks every widget bound to them.                                                                                                      |
| Tasks (`execution.taskSupport`)                                                                      | 2025-11-25, experimental.                                                                                                                                                                                                                                  | `experimental.tasks`.                                                                                                                              | Not needed for dashboards; long calls just time out.                                                                                                                                         |
| Authorization (OAuth 2.1, Client ID Metadata Documents)                                              | 2025-06-18 and 2025-11-25.                                                                                                                                                                                                                                 | `OAuthClientProvider` with `clientMetadataUrl` for the Streamable HTTP and SSE transports.                                                         | Remote servers that only take OAuth (several of the examples below) need this in the MCP host.                                                                                               |

The spec also says hosts **SHOULD** keep a human in the loop for tool calls and show inputs before
calling. A dashboard's calls are shown and confirmed once, when the dashboard is saved; after that
the same exact calls repeat without asking.

## What real servers expose (checked 5 November 2026)

These are examples to test the generic design against, not special cases.

**Vercel** (remote, `https://mcp.vercel.com`, OAuth only; clients must be reviewed by Vercel or
identify themselves with a Client ID Metadata Document, so Strukt needs the OAuth step with a
CIMD `client_id`). A large catalog grouped as deployments, projects, observability, web analytics,
domains, environment variables, feature flags, billing and more. Useful read tools:
`list_deployments` (filters: project, target, state `BUILDING|ERROR|READY|…`, branch, sha,
since/until), `get_deployment`, `list_deployment_events`, `list_projects`, `get_project`,
`get_runtime_errors`, `get_runtime_logs`, and web analytics (`count_pageviews`,
`aggregate_pageviews` and `get_web_analytics` with `by: day|week|route|country…`). The docs do not
say whether tools carry annotations or output schemas; Strukt finds out from `tools/list` at
connect time. A deployments dashboard (latest per environment, failures this week, build time,
pageviews per day) is fully possible from read tools.

**Resend** (`resend-mcp` 2.28.0, stdio or Streamable HTTP; remote `https://mcp.resend.com/mcp`
with OAuth or an API key as a bearer token). Read tools are annotated `readOnlyHint: true`. It is
**not** only sending: `get-email-metrics` returns account delivery and engagement metrics (sent,
delivered, bounced, opened, clicked, complained, rates) over a date range with
`granularity: hourly|daily|weekly|monthly` and `dimensions: period|domain|email|broadcast`;
`list-emails` gives each email's `last_event`; `get-usage` gives quota use; broadcasts list
recipients by event. **No tool returns `structuredContent` or has an `outputSchema`**: results are
text such as `- delivered: 1204` lines. Email stats dashboards are possible, but only through the
text fallback below.

**Better Stack** (remote `https://mcp.betterstack.com`, OAuth or bearer token). Monitors with
availability and response times, heartbeats, incidents with timelines, on-call, ClickHouse SQL over
logs, spans and metrics, and its own dashboards. No read-only mode; tools can be limited with
`X-MCP-Tools-Only` and `X-MCP-Tools-Except` headers, which Strukt can set from a server's config.
An uptime and incidents dashboard is fully possible.

**Railway** (remote `https://mcp.railway.com` over OAuth, or the `railway mcp` CLI bridge).
The remote list is small (`list-projects`, `list-services`, feature flags, `redeploy`,
`accept-deploy` marked destructive, an agent tool). Deployments, logs and metrics
(`list_deployments`, `environment_status`, `service_metrics`, `http_error_rate`,
`http_response_time`) exist only in the local server. A dashboard needs the local server; the
remote one can show only services. Its `railway-agent` tool is a model behind a tool and must
never be a dashboard source (it is not read-only and its output is not stable).

Honest summary: deployments and uptime dashboards work well; email stats work with the text
fallback; anything a server has no read tool for cannot be shown, and Strukt will say so in the
explore conversation instead of inventing numbers.

## Generic by design

- **No per-service code.** The MCP host, the explore flow, extraction, refresh and the component
  library work only with what `tools/list`, `resources/list` and the results say.
- **Recommendations** stay as today: repo signals (dependency names, config files, env names in
  `.env.example`) mapped to a registry search, then the registry's packages and remotes. The signal
  table is data, extended by pull request; a signal names a search term and a category, never a
  tool. Per project, signals are read from the app folder first, then the repo root
  (a `vercel.json` in `apps/web` points at `web`; `RESEND_API_KEY` in the root `.env.example` points
  at the whole repo and so at every app).
- **Exploring a server** is the same for every server: group its tools by annotations
  (read-only, writes, destructive, unannotated), by output (`outputSchema`, text), and by shape of
  the input (time ranges, pagination, ids); say plainly what can be watched and what can't; ask
  what you want to see.

## Projects and MCP servers

- **Scope.** A server is added to the app (today's behavior) or to a project. A server on the
  whole-repo project is inherited by every app project of that repo, with the same "from …" badge
  layered settings use. A project can turn an inherited or app-wide server off for itself.
- **Who gets it.** For a project: the project chat, every new session in its spaces (the Claude
  provider still sets `strictMcpConfig`, ADR 0006), Home's turns that act on that project (Home gets
  the union of servers of the projects its snapshot points at, read tools only unless a card
  confirms), and dashboards.
- **Data model.** `mcp_servers` gains `scope` (`app` or `project`) and `projectId`. The project's
  committed definitions live in `.strukt/mcp.json` (below); the database row holds the local
  confirmation, status and last tool list.
- **Starting a server from the repo.** A teammate's committed `.strukt/mcp.json` never starts
  anything by itself. Opening the project lists those servers as "In the repo, not yet confirmed"
  with the exact command or URL, as for any new server (ADR 0006 point 1).
- **Tool metadata.** `listTools()` keeps `title`, `annotations`, `outputSchema` and `execution`;
  the host also lists resources and templates when the server has the capability.
- **OAuth.** Remote servers that require it sign in through the browser with a CIMD `client_id`
  served from Strukt's site; tokens and refresh tokens go to the Keychain as
  `mcp.<server>.oauth`.

## The project chat

Home scoped to one project, built from the same parts.

- **Session.** One Home-style session per project (`home_chapters` gains `projectId`; null is Home).
  Chapters, memory, cards and digests work the same. The project's Home memory group ("Projects")
  is the project chat's memory, so both see the same facts.
- **Snapshot.** The same snapshot function with a project filter: the project and its environments,
  its open spaces with phase and next step, its Work items and Up next, reviews on its repo, its
  Inbox cards, its usage today and this month, its MCP servers with status, its dashboards with
  their latest values. Smaller than Home's, so it costs fewer tokens per turn.
- **Tools.** The router tools Home has, with the project id bound where a procedure takes one
  (`start_work` resolves to this project unless you name another), plus the project's MCP servers.
  Read tools run; confirm tools make the same cards; `never` stays absent. Dashboard tools
  (`dashboards.propose`, `dashboards.apply`) are `confirm`: the agent proposes, you apply.
- **Cards.** Ready to create, confirmation cards, receipts and live tiles exactly as in Home. A new
  card, **Dashboard plan**, lists the widgets with each source call, the component and the refresh.
- **Costs.** Project chat turns are recorded with `purpose: 'project'` and the project id, so they
  count toward the project's usage and show as their own row ("Project chat").

## Where each number on the page comes from

| On the page                           | Source                                                                                                           | Notes                                                                                                                                  |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Cost and tokens, 7 or 30 days, by day | `calls` (`kind` turn/model) joined to `spaces.projectId`, plus `purpose: 'project'` calls                        | New: per-day buckets and per-project model split. Estimates at list prices, as Activity says.                                          |
| Models used                           | the same rows' `usage` keys                                                                                      | Share of tokens and cost per model.                                                                                                    |
| Budget bar                            | the project's "Monthly budget alert" setting (project AI tab)                                                    | Hidden when unset.                                                                                                                     |
| Spaces by state                       | `spaces` with the project id                                                                                     | Same state order as the sidebar.                                                                                                       |
| Environments                          | project config                                                                                                   | The latest deployment per environment only when a widget the user pinned provides it. Strukt does not know a host's deploys by itself. |
| Workflow and gates                    | project config (Workflow tab)                                                                                    |                                                                                                                                        |
| References and context                | references (D14.5), project notes, repo skills (`.claude/skills`, `skills-lock.json`), the project's Home memory |                                                                                                                                        |
| Integrations                          | providers bound to the project (tracker team, code host repo), MCP servers in scope, recommendations             |                                                                                                                                        |
| Dashboard values                      | the dashboard cache (local), with data age                                                                       | Never computed by a model at view time.                                                                                                |

## Dashboards

### The spec

A dashboard is a JSON document, `.strukt/dashboards/<id>.json`, validated by a zod schema in
`@strukt/shared` and versioned with `"version": 1`. It is declarative: sources (exact MCP calls),
transforms (a small fixed set), and widgets (components with props and a grid position). Nothing in
it runs as code.

```jsonc
{
  "version": 1,
  "id": "deploys",
  "title": "Deploys",
  "refresh": "5m",
  "sources": {
    "web": {
      "server": "vercel",
      "tool": "list_deployments",
      "args": { "projectId": "{{var.vercelProject}}", "since": "{{now-7d}}", "limit": 100 },
      "read": { "from": "structured", "path": "$.deployments[*]" },
      "fields": { "state": "state", "at": "createdAt", "target": "target", "ms": "buildingMs" },
      "link": "inspectorUrl",
    },
    "incidents": {
      "server": "betterstack",
      "tool": "incidents",
      "args": { "from": "{{now-7d}}" },
      "read": { "from": "text-json" },
    },
  },
  "vars": { "vercelProject": "web" },
  "widgets": [
    {
      "id": "fails",
      "type": "stat",
      "x": 0,
      "y": 0,
      "w": 3,
      "h": 2,
      "data": { "source": "web", "filter": { "state": "ERROR" }, "reduce": "count" },
      "props": { "label": "Failed deploys, 7 days", "good": "low" },
    },
    {
      "id": "timeline",
      "type": "timeline",
      "x": 0,
      "y": 2,
      "w": 12,
      "h": 3,
      "data": {
        "merge": [
          { "source": "web", "time": "at", "label": "state" },
          { "source": "incidents", "time": "started_at", "label": "name" },
        ],
      },
      "props": { "label": "Deploys and incidents" },
    },
  ],
}
```

- **Sources** name a server id, a tool (or a resource URI), arguments, and how to read the result.
  Arguments allow only literal values and a few templates: `{{now}}`, `{{now-7d}}`-style offsets,
  `{{var.x}}`, and project values such as `{{env.Main.url}}`. No string building beyond that.
- **Reading a result** (`read.from`):
  - `structured`: `structuredContent`, checked against the tool's `outputSchema` when it has one.
  - `text-json`: the text block parsed as JSON (servers that return JSON as text).
  - `text-pattern`: a pattern with named groups (`^- (?<metric>\w+): (?<value>[\d.]+)$`, multiline)
    run by a linear-time matcher (RE2 semantics, no backreferences or lookarounds), with a time and
    size cap. Each match is a row.
  - `model`: only when you turn it on for that source (below).
- **Links** (`link`, optional): a field of each item that holds its URL on the service (a
  deployment's inspector page, an incident page). See "Links to items" below.
- **Paths and fields** use a JSONPath subset (`$.a.b`, `[*]`, `[0]`, no filters or scripts).
- **Transforms** (in a widget's `data`): `filter` (equals, in, ranges), `reduce` (count, sum, avg,
  min, max, latest, first), `groupBy` a field, `bucket` time by hour, day, week or month, `sort`,
  `limit`, `ratio` of two reductions, `merge` rows of several sources on a shared time field, and
  `join` two sources on equal keys. That is the whole language; anything else is out of scope.
- **History.** When a tool only returns "now" (an uptime percentage, a queue length), the daemon
  keeps each refresh's value so a `line` can show it over time (`"keep": "30d"`). The kept values
  live in the local database.
- **Approval** is local, not in the spec: a hash of each source's server, tool, arguments and the
  tool's definition at approval time (input schema, output schema, annotations). A committed
  dashboard from a teammate shows "Confirm its 3 calls" before its first refresh on your Mac.

### The component library

Strukt's own components, documented with typed props (zod in `@strukt/shared`, the same schema
the agent reads as a tool description). Each takes rows or a value from its `data`, and draws with
theme tokens. Charts use four series tokens derived from the theme's terminal colors and snapped
into a readable band per mode (validated for color-vision deficiency on the theme's dark and light
surfaces; the mock's defaults are `#3f8fd6 #c8823f #a35fd0 #2f9e8f`). Status colors stay reserved
for status.

| Component            | Props (beyond `label`)                                                                                                             | For                                     |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `stat`               | `value`, `unit`, `format` (number, percent, duration, money), `delta` (vs a previous window), `good` (high or low), `spark` (rows) | One number that matters                 |
| `line`               | `x` (time field), `series` (≤4 fields or a group field), `area`, `yFormat`, `markers`                                              | Change over time                        |
| `bar`                | `x` (category or time bucket), `series`, `stacked`, `horizontal`, `yFormat`                                                        | Comparing amounts                       |
| `sparkline`          | `values`, `format`                                                                                                                 | A trend inside a row or stat            |
| `table`              | `columns` (`field`, `label`, `format`, `status`), `sort`, `limit`, `link` (a field holding a URL)                                  | Recent items                            |
| `list`               | `title`, `meta`, `status`, `time`, `link`, `limit`                                                                                 | Feeds: latest deploys, open incidents   |
| `status`             | `items` (`label`, `state` mapped to ok, warn, bad, unknown via a `map`)                                                            | Health at a glance                      |
| `progress`           | `value`, `max`, `thresholds`                                                                                                       | Quota and budget use                    |
| `timeline`           | `time`, `label`, `kind` (per source)                                                                                               | Events from several servers on one axis |
| `text`               | `markdown` (static)                                                                                                                | Notes for whoever opens the dashboard   |
| `section` and `grid` | `title`, `columns` (12), widget `x`,`y`,`w`,`h`                                                                                    | Layout                                  |

Every chart has a table view, hover values, a legend for two or more series, and an empty state
("No deploys in the last 7 days"). Nothing is colored by rank; a series keeps its color when a
filter drops another.

### Building one

1. **Connect** a server (Settings › Integrations or the project's Connections tab). Strukt lists its
   tools, resources and their annotations.
2. **Explore this server** opens the project chat with a short, generic read: how many tools, how
   many are read-only, which return structured data, which take a time range, which look like
   lists or counts. The agent proposes three or four things worth watching from those tools and
   asks what you want. It calls nothing yet.
3. **You ask** ("a dashboard of web and api deploys, with failures and build time" or "uptime and
   incidents next to our deploys").
4. **The agent samples**: it may call read-only tools (annotated `readOnlyHint: true` on a server
   you confirmed) to see real output; any other tool needs a confirmation card first. Samples stay
   in the chat session.
5. **Dashboard plan card**: each widget with its component, its exact source call, how the result
   is read (and, for text, the pattern and what it extracted from the samples), the refresh
   interval and the number of calls per hour. Build it, Edit the plan, or Not now.
6. **Strukt validates** the spec (schema, components, transforms), dry-runs every source once,
   shows the dashboard, and saves it locally. "Save in the repo" puts it in `.strukt/dashboards/`.

### Which calls may refresh

- Only a source you approved, unchanged since approval, may refresh.
- The tool must be annotated `readOnlyHint: true`, or you confirmed it once as read-only ("This
  tool has no read-only mark. Use it to refresh this dashboard?").
- A tool with `destructiveHint: true` or `readOnlyHint: false` is never a refresh source, whatever
  you say. An agent tool (a tool whose description says it runs a model or takes actions) is
  flagged and left out.
- When `tools/list_changed` arrives or the tool's definition hash changes, the sources using it
  pause until you look ("The tool changed. Check it again").

### Refreshing

- **Who.** The daemon's upkeep, a new job "Dashboards" (default every 5 min per source, at least
  1 min), the same loop as other upkeep. No AI tokens are spent on refresh.
- **Deduplication.** Identical calls (server, tool, arguments after templates) across widgets and
  dashboards run once per interval.
- **When.** While Strukt runs. Slows ×6 when you are away 15 min, like upkeep. Opening a dashboard
  refreshes anything older than its interval; Refresh always runs at once.
- **Push.** A resource source on a server with `resources.subscribe` refreshes on
  `notifications/resources/updated` instead of polling.
- **Rate limits.** At most 30 calls per minute per server by default (a server setting); a
  rate-limit error or `Retry-After` backs off (1, 2, 5, then 10 min) for that server only. Calls
  are recorded in `calls` with `purpose: 'dashboard'`, so Activity's Live flow and the server's
  card show them.
- **Low bandwidth:** sources refresh at most every 15 min, only on dashboards you pinned. **Offline:**
  nothing refreshes; every widget shows its last value and its age. **Usage limits** (Claude) don't
  apply to refresh; building and changing with AI wait for the reset like any turn.
- **Errors.** A widget keeps its last good value and says what went wrong in plain words: "Vercel
  needs a new sign-in", "list_deployments said: project not found", "The result no longer matches
  the pattern". The server's own card shows "needs a new token" as today. Fixing the source is one
  click (Edit source) or one question to the chat ("Fix this widget").

### The engine as built (D18.5)

- `@strukt/core` `createDashboards` reads specs through a `DashboardSpecSource` (each repo's
  `.strukt/dashboards/`, and `<data>/dashboards/` for app dashboards) and reaches servers through
  an `McpCaller` (the daemon's MCP host: `callFor` for a project, app servers for app
  dashboards). The daemon's upkeep job "dashboards" looks for due sources every minute.
- Results live in `dashboard_sources` (last good rows, state, error, backoff), `dashboard_history`
  (`keep` sources; each row stamped `_at`) and `dashboard_approvals`. None of it goes in `.strukt/`.
- Transforms run in a fixed order: rows (`source` or `merge`), `join`, `filter`, grouping
  (`bucket`, `groupBy`, `reduce`, `ratio`; buckets in local time, empty ones filled), `sort`,
  `limit`. A lone reduction is also written as `value`; a group without a reduction is its first
  row plus `count`.
- Errors back off by doubling the interval, up to an hour. Patterns run with a 250 ms cap.
- Not yet: the `model` reading (refused at refresh: it would spend tokens), resource sources
  (the host doesn't read resources yet), push on `resources/updated`, the "you confirmed it as
  read-only" exception for unmarked tools (unmarked tools are refused), and "only pinned
  dashboards" in low-bandwidth mode (every dashboard refreshes at most every 15 min).
- `dashboards.refresh` and `dashboards.approve` are `confirm`: Home asks first, like every action.

### The builder as built (D18.7)

- The project chat's tools are router procedures under `dashboardBuilder.*` (not
  `dashboards.propose` / `apply`): `catalog`, `sample`, `preview` and `previewChange` are `read`;
  `build` and `change` are `confirm`. `@strukt/core` `createDashboardBuilder` does the work over
  the engine and `core.dashboardFiles`.
- Sampling goes through the engine's `test`: one call, nothing saved, and the refresh rule
  (`readOnlyHint === true` and not `destructiveHint`) applies, so any other tool is refused
  before it is called. The agent sees the first 20 rows.
- A `confirm` procedure's meta may name a `card`: a read procedure Home runs with the same input
  before it shows the card. Its answer is the card's content (`found.preview`); when it fails,
  the agent gets every problem back and no card is shown. `build` uses `preview`, `change` uses
  `previewChange`. A proposal is refused when the spec or a widget doesn't parse, a source isn't
  read-only, a sample call fails, a source has no widget, the id is taken (build) or the change
  changes nothing.
- The Dashboard plan card lists each widget (component, label, tool, what it does with the
  rows), draws the real widgets on the sampled rows, and lists every call confirming approves
  with its interval. Build it saves `.strukt/dashboards/<id>.json` and approves exactly those
  sources; Change the plan and Not now decline (the agent hears it with the next message).
- A change is given as widgets to add, remove or replace and sources to add, replace or remove,
  applied to the file as it is when you confirm. Its card shows the diff (added, changed with
  what it was, removed), the dashboard after the change on sampled rows, and every call it
  approves, new ones marked.
- `projectChat.dashboard` (Build with AI and Change with AI on the Dashboards tab, Make a
  dashboard on Connections) starts the conversation from a server or about one dashboard.
- Not yet: checking a text pattern against two samples, the opt-in model reading, and app
  dashboards (Home's chat, D18.9).

### Text-only results

When a tool returns only text (Resend today), the agent designs the reading once, at build time:
a `text-pattern` or `text-json` rule, checked against at least two sample results and shown with
what it extracted. Refresh then runs the rule without a model. If the text changes and the rule
stops matching, the widget says so and keeps its last value; asking the chat to fix it is one turn.

A per-refresh small-model extraction (`read.from: "model"`, Haiku 5.5) exists only when you turn
it on for that source, with the estimate shown ("about 600 tokens per refresh, about $0.04 a day at
every 15 min"). It is recorded as Strukt's own call and capped by the project's budget.

### Changing a dashboard

- **By asking**, in the dashboard's chat strip or the project chat: the agent proposes a change as
  a diff of widgets ("Adds: Bounces per week, bar, get-email-metrics weekly"). Apply or Discard.
- **By hand**, in Edit: drag to move, drag the corner to resize on the 12-column grid, and select
  a widget to edit its source (server, tool, arguments), how it's read, its component and props,
  and its refresh. "Test this source" runs it once and shows the rows. Removing a widget asks
  nothing (Undo in the toast); removing a dashboard asks first.

### Links to items

A tool result often carries a URL for each item: a deployment's inspector page, an incident's
page, a ticket. A source names that field once (`"link": "inspectorUrl"`, or a template over the
item's fields such as `"https://example.com/items/{{id}}"` when the result has only an id), and
every widget that shows the item can open it:

- **list** items and **table** rows open their item; hovering shows the hover background, the
  title in the link color and an open icon, with a tooltip naming the host.
- **timeline** marks open their event (a failed deploy mark opens that deployment).
- **stat** gets an open icon in its header when its widget sets `link` to one URL (the failed
  deployments list, the incident it counts).

Rules: only `http:` and `https:` URLs are kept; anything else (`javascript:`, `file:`, custom
schemes, relative paths) is dropped at extraction and the item shows without a link. Links open
in the default browser through the app's usual external-link handling (`shell.openExternal`
after the same checks every external link gets), never inside Strukt and never with Strukt's
data appended. A link is data from the server: it is shown with its host before you click, and
the cache stores it like any other field.

### App dashboards (Home)

Besides a project's dashboards, Home › Dashboards holds dashboards that span projects: production
of every app, incidents across repos, support tickets from an app-wide tracker.

- **Sources name their scope.** A source is `{ "project": "web", "server": "vercel", … }` for a
  server of a project (resolved through the same inheritance as sessions, so a server on the
  whole-repo project works for each app), or `{ "server": "jira", … }` with no project for a
  server added to the app. The same server in two projects is two sources with their own
  credentials and refresh state; the widget's source tooltip says "Vercel in web".
- **Stored on this Mac**, in Strukt's data folder (`dashboards/<id>.json` next to the app's other
  config), never in a repo's `.strukt/`, since it spans repos. Settings › Advanced › Export carries
  it to another Mac; approvals stay per Mac as for project dashboards.
- **Built from Home's chat** the same way: Home's session sees the servers of every project and
  the app (read tools only), explores, proposes a Dashboard plan card, and builds on confirm.
- **Listing.** Home › Dashboards shows the app dashboards first, then every project's dashboards
  (opening one goes to that project's page).
- A project dashboard can be copied to the app (its sources gain the project), and an app
  dashboard whose sources all belong to one project can be moved into that project.

#### As built (D18.9)

- A source's `project` holds the project's id (`prj_…`), not its name, since names can repeat
  and change. Settings export writes each app dashboard with the repo and app folder of every
  project its sources name, and import swaps in this Mac's project for the same repo and folder;
  a dashboard whose project isn't here is listed as skipped until you add it.
- `core.appDashboardFiles` keeps `<data>/dashboards/<id>.json`; `dashboards.files.*` and the
  builder take `projectId: null` for them. The engine reaches a source's server through its
  `project` (`mcp.callFor`), or app-wide servers without one.
- Home's session gets the app's servers and every project's, the builder rules for app
  dashboards, and `home.dashboard` starts a dashboard conversation in Home.
- The server picker lists app-wide servers first, then each project's own (its project's and its
  whole repo's), grouped by project name, with read-only tools only.
- Not yet: copying a project dashboard to the app, or moving an app dashboard into a project.

### Several servers in one dashboard

Sources may come from any servers in the project's scope. Widgets combine them with `merge` (rows
on one time axis, as in a timeline of deploys and incidents) or `join` (rows with equal keys, such
as a commit sha). Each source keeps its own interval and error state, and the widget says which
source is stale.

### Secrets and data

- No secret is ever in a spec, a source or the cache. Arguments that look like secrets (keys named
  `token`, `key`, `secret`, `password`, or values matching known token shapes) are refused at
  validation.
- Results are cached in Strukt's database, `0600`, kept 30 days, never in `.strukt/` and never
  committed. A dashboard's rows reach a model only when you ask the chat about it or edit with AI.
- The agent sees samples only from read-only calls during building, and they stay in that session.

### What can't be done, and risks

- **No numbers a server has no read tool for.** If a service exposes no metrics tool, the
  dashboard can only count what lists return.
- **Annotations are hints.** A malicious or careless server can mark a write tool read-only.
  Mitigations: only servers you confirmed, the exact call confirmed once, definition hashes, and
  the destructive mark always wins. Still a residual risk; the confirm copy says so.
- **Text formats drift.** Pattern rules break when a server reformats text; the fallback is a fix
  turn, not silent wrong numbers.
- **Remote OAuth servers** need the CIMD sign-in in the MCP host before any of this works for them.
- **Large lists.** Pagination is followed up to 10 pages per source per refresh; beyond that the
  widget says it shows the latest 1,000 rows.
- **No server-drawn UI.** Interactive views that servers ship as `ui://` resources are not rendered
  in dashboards; that would run remote code. Strukt's own components only.
- **Polling cost.** Many dashboards × many sources can hit a service's quota. The plan card shows
  calls per hour and the per-server cap holds.
- **Not a monitoring system.** No alerts from dashboards in this version (a stat's threshold colors
  it, nothing more); the service's own alerting stays the place for paging.

## Config in the repo: `.strukt/`

One folder, two kinds of files, split by a generated `.gitignore`:

```
.strukt/
  .gitignore            generated; ignores local/ (and nothing else)
  project.json          project settings that make sense for everyone (catalog keys with project: true)
  apps/<app>.json       per-app project settings in a monorepo (web, api), extends project.json
  workflows/<id>.json   workflows and their phase instructions
  mcp.json              MCP server definitions: command or URL, args, env and header *names*
  dashboards/<id>.json  dashboard specs
  rules.md              project rules for agents (already protected by the guard)
  local/                never committed
    notes/, brief.md, ticket.md, proofs/    a space's notes (today's .strukt/*.md and proofs)
    cache/              anything derived
```

- **Committed** is configuration only. **Never committed**: usage, tokens, costs, call logs,
  dashboard values and history, approvals, OAuth tokens, secrets, caches. Those stay in Strukt's
  database or the Keychain; the few files a space writes go under `.strukt/local/`.
- **Migration.** Spaces today exclude the whole `.strukt/` with `info/exclude` (shared by all
  worktrees of a repo). That line changes to `.strukt/local/`, and space notes move to
  `.strukt/local/` (chapters, travel's `ticket.md` and verification's `proofs/` read the new path,
  and the old one for spaces made before). The generated `.strukt/.gitignore` also lists `local/`
  so a clone that never ran Strukt ignores it too.
- **Layering.** Committed project values sit between app and your own project values: app <
  repo (committed) < your local project override < space. A badge says "from the repo".
- **Secrets** are names: `"env": { "RESEND_API_KEY": { "secret": true } }`. Each person enters the
  value once; it goes to the Keychain as today.
- **Seeing and committing.** Project settings › Saved in the repo shows what is in the repo, what
  is only on this Mac, and the pending changes as a diff per file. **Commit** goes through Strukt's
  normal commit path, confirmed: to a new branch with a draft PR (the default), or to the current
  branch of the repo's main checkout when it is clean. Strukt never pushes without the PR flow you
  already confirm. Agents can't write `.strukt/` (policy guard), so every change there is yours.
- **Pulling.** When `git pull` (in any space or the main checkout) changes `.strukt/`, Strukt
  re-reads it and lists what changed; new servers and new dashboard calls wait for your confirm.

## Proposed plan steps

A new delivery before Ship 1.0, since it depends on D12 (Home), D13 (MCP), D15 (usage) and D17.2
(settings). If the plan keeps D18 for Ship, call it **D17b** or renumber Ship to D19; the IDs below
use **D18** for the new delivery.

**D18. Project page, project MCP and dashboards.** Depends on D12, D13, D15, D17.2.

| Step  | What                                                                                                                                                                                                                                                                                                                                                            |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D18.1 | Project config in the repo: the `.strukt/` layout with generated `.gitignore`, space notes moved to `.strukt/local/`, read and write of `project.json`, `apps/*.json`, `workflows/`, `mcp.json`; "from the repo" layer; Saved in the repo screen with diff and confirmed commit (new branch and draft PR, or the clean main checkout).                          |
| D18.2 | Project-scoped MCP: `scope`/`projectId` on servers, inheritance from the whole-repo project, per-project turn-off, sessions of a project's spaces and the project chat get its servers; full tool metadata (`title`, `annotations`, `outputSchema`), resources and templates; OAuth with a CIMD `client_id` for remote servers; recommendations per app folder. |
| D18.3 | Project page overview: usage by day and by model per project (new query), models, spaces by state, environments, workflow, references and context, integrations, Saved in the repo state, settings entry; sidebar click opens it, the chevron folds.                                                                                                            |
| D18.4 | Project chat: Home sessions with a project id, scoped snapshot and tools, the same cards, `purpose: 'project'` usage, "Explore this server".                                                                                                                                                                                                                    |
| D18.5 | Dashboard spec and engine: zod schema v1, reading rules (structured, text-json, text-pattern with a linear-time matcher), transforms, templates, approvals with definition hashes, refresh job with dedupe, per-server rate cap and backoff, offline and low-bandwidth rules, history, cache with data age.                                                     |
| D18.6 | Component library in `@strukt/ui-kit` (stat, line, bar, sparkline, table, list, status, progress, timeline, text, section and grid) with typed props, table views, hover, series tokens validated per theme; the props schema doubles as the agent's documentation.                                                                                             |
| D18.7 | Building and changing with AI: Dashboard plan card, sampling with read-only calls only, dry run, change proposals as widget diffs; opt-in small-model reading with its estimate.                                                                                                                                                                                |
| D18.8 | Editing by hand: grid move and resize, widget inspector (source, reading, link, component, props, refresh), Test this source, Undo; Save in the repo. Links to items in lists, tables, timelines and stats (http and https only, opened in the default browser).                                                                                                |

| D18.9 | App dashboards in Home: sources scoped to a project or the app, stored in Strukt's data folder and exported with settings, built from Home's chat, listed with every project's dashboards. |

**Acceptance**

- Clicking `web` in the sidebar opens its page; its 30-day cost equals the sum of its spaces' and
  its project chat's costs in Activity › Usage for the same period.
- A server added to the whole-repo project reaches a new session in a space of each app project,
  and not a space of another repo; a `.strukt/mcp.json` from a fresh clone starts nothing until
  confirmed.
- "Make a dashboard of deploys and incidents" on two connected servers produces a dashboard that
  refreshes every 5 minutes with no model calls in `calls`, from read-only tools only; turning the
  network off keeps the last values with their age, and back online it catches up.
- A source whose tool is reannotated as not read-only stops refreshing and says why.
- A text-only tool's dashboard reads its numbers with a pattern rule and no model; changing the
  sample text makes the widget say it can't read the result.
- Clicking a failed deploy in a list or on a timeline opens that deployment's page in the
  default browser; a `javascript:` or `file:` link in a result is dropped and the row shows
  without one.
- A Home dashboard with sources in two projects and one app-wide server refreshes each with its
  own credentials, and is not written to either repo.
- Saved in the repo commits only `.strukt/` config files; usage, values, approvals and space notes
  never appear in `git status`.

## Sources

- MCP specification 2025-11-25: Tools (annotations, output schema, structured content, resource
  links), Resources (subscribe, list changed, templates), Authorization.
  https://modelcontextprotocol.io/specification/2025-11-25/server/tools ,
  https://modelcontextprotocol.io/specification/2025-11-25/server/resources
- `@modelcontextprotocol/sdk` 1.32.2 as installed (`dist/esm/types.js`, `client/index.d.ts`,
  `client/auth.d.ts`).
- Vercel MCP: https://vercel.com/docs/agent-resources/vercel-mcp and its tools reference
  (deployments, web analytics), checked 5 November 2026.
- Resend MCP: https://github.com/resend/resend-mcp v2.28.0 (`src/tools/emails.ts`, `usage.ts`),
  https://resend.com/docs/knowledge-base/mcp-server
- Better Stack MCP: https://betterstack.com/docs/getting-started/integrations/mcp/
- Railway MCP: https://docs.railway.com/reference/mcp-server
