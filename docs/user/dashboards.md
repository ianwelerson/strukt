# Dashboards

A dashboard shows what a project's services report: deploys, uptime, incidents, error counts, email quota. It is built from the project's MCP servers and [API sources](#api-sources), and drawn with Strukt's own widgets.

A dashboard is a file, not a program. It names the exact read-only calls to make, how to read each result and which widget shows it. Strukt's engine makes those calls on a schedule. **Refreshing a dashboard spends no AI tokens**: no model runs, and no code from the dashboard runs. The one exception is a source you chose to [read with AI](#reading-a-source-with-ai), and only when its result changed.

## Where dashboards live

- **A project's dashboards** are files in its repo: `.strukt/dashboards/<id>.json`. Commit them and your team gets the same dashboards. See [The `.strukt/` folder](strukt-folder.md).
- **App dashboards**, in Home, span several projects. They live in Strukt's data folder on your Mac (`dashboards/<id>.json`) and travel with **Export settings**, or in a repo your team shares. See [Dashboards in Home](#dashboards-in-home) and [Sharing dashboards](#sharing-dashboards).

Fetched values never go in the file. They stay in Strukt's database on your Mac, with their history, the calls you confirmed and their errors.

The project page's **Dashboards** tab lists a project's dashboards. **New dashboard** opens the [dashboard builder](#building-one-with-ai) in the tab, which checks your servers and offers a few dashboards to pick from. **Blank dashboard** makes an empty one to build by hand. A dashboard's header says how old its data is, how often it refreshes and how many calls it makes, with no AI. Its buttons: **Refresh**, **Change with AI**, **Edit**, **Saved in the repo** (**Add to the config space** once its file changed on this Mac), and a menu with **Rename**, **Duplicate**, **Copy to Home** and **Delete**.

## Range and filters

A dashboard can have a bar under its header: a **Range** like 24 hours, 7 days or 30 days, and filters like **Status: All, Delivered, Bounced**. The dashboard sets each one's default, and everyone who opens it starts there.

- **Your choice stays on your Mac.** Picking another range or filter keeps it for you only, refreshes the dashboard and never changes the file. **Reset to default** puts it back.
- **No new confirm.** The calls you confirmed already take the range as a value, so changing it doesn't ask again.
- To change the default for everyone, use **Change with AI** (“show the last 24 hours”) or edit the spec.

See [Controls](#controls) for how a spec declares them.

## Refresh

The engine refreshes each source on its own interval:

- **Every 5 minutes** by default. A dashboard or a source can set `refresh` from `1m` to `24h`.
- **Six times slower** while you are away from the Mac.
- **At most every 15 minutes** in low-bandwidth mode.
- **Never while offline** or while memory is critical. Each widget keeps its last value and shows how old it is.
- **Identical calls run once** for every widget and dashboard that has them.
- **At most 30 calls a minute per server.** A server that says it is rate limited waits 1, 2, 5, then 10 minutes. A source whose call fails waits its interval, then twice that, and so on up to an hour.
- A call that takes longer than 30 seconds fails.
- A call cut by the Mac sleeping or the connection dropping isn't a failure. The source keeps its last rows and runs again on the next refresh.

A dashboard you just built shows data at once: the rows its plan card was drawn from, dated when they were sampled. A refresh replaces them right away. A dashboard that opens with no data yet and confirmed calls fetches once by itself, so you don't need **Refresh**.

**Refresh** runs a dashboard's confirmed calls now, whatever their interval. Data counts as stale a minute after its interval runs out. Every refresh call shows in Activity's Live flow.

## Confirming a dashboard's calls

Nothing refreshes until you confirm it on your Mac. A dashboard from a teammate, or one you just made, says **Confirm this dashboard's calls before it refreshes.** Confirming approves each source exactly as it is now: its server, tool, arguments and the tool's definition.

Only read-only calls refresh on a plain confirm:

- The tool must be marked read-only by its server (`readOnlyHint`).
- A tool marked as one that can change or delete things (`destructiveHint`) is never called, whatever else it says, and can't be allowed.
- A tool its server doesn't mark either way waits with **… isn't marked read-only, so refresh calls it only if you allow this exact call.** Confirming the dashboard's calls leaves it out. **Review the call** opens a card that says plainly the tool isn't marked read-only, so Strukt can't tell whether calling it changes anything, and shows the server, the tool, what it says it does and its exact arguments. **Allow this call** lets refresh make exactly that call. Another argument, a change to the tool's definition or its marks, or a new server asks again. Confirming the dashboard's calls again never changes a call you allowed. **Add widget** and building with AI offer it only when its name reads like a lookup (get, list, search…), tagged **Asks first**. A tool like `redeploy` is never offered. Building with AI and **Test this source** call it only once you allowed that exact call on a dashboard.
- A source [read with AI](#reading-a-source-with-ai) refreshes like any other. Confirming it also covers the fields the model reads. Without Claude connected it is refused and says why.

Each source has a state: fresh, waiting for its first refresh, failed (its rows are the last good ones), waiting for your confirm, changed, waiting for you to allow a tool that isn't marked read-only, refused, or needing its server.

A dashboard whose server isn't added on this Mac (a teammate's dashboard from the repo, say) still lists with all its widgets, and says so under its header: **Connect Resend to view this dashboard.**, with why and the fix. **Review and add** confirms the server's entry from the repo's `.strukt/mcp.json`. **Add server…** finds it in the MCP Registry. Both show exactly what runs and ask first. A server that is added but not ready shows the same reason and fix as on the Connections tab, like **Needs uv** with **Install uv…**. The list says it too. When a source or its tool changes after you confirmed it, it stops with **This source or its tool changed since you confirmed it. Check it again.** A refused source says why, like “… isn't marked read-only, so refresh never calls it.”

Approvals stay on your Mac. A teammate confirms the calls on theirs.

## When a widget can't show its data

A widget never shows a raw error or a blank. It says what's wrong and offers one fix:

| What happened                       | The widget says                                               | Its fix               |
| ----------------------------------- | ------------------------------------------------------------- | --------------------- |
| The server isn't added here         | Connect Resend to view this dashboard.                        | **Connect Resend**    |
| The calls aren't confirmed          | Confirm this dashboard's calls before it refreshes.           | **Review the calls**  |
| The sign-in expired                 | Resend's sign-in expired.                                     | **Sign in again**     |
| The key or token was turned down    | Resend turned down its key or token.                          | **Replace the key**   |
| The sign-in lacks access            | Resend's sign-in can't read this. It needs more access.       | **Check its access**  |
| The server isn't answering          | Resend isn't answering.                                       | **Try again**         |
| The call took more than 30 seconds  | Resend took too long to answer.                               | **Try again**         |
| The server asked to slow down       | Resend asked Strukt to slow down. It waits a few minutes.     | Tries again by itself |
| The answer has another shape        | Resend answered in a shape this dashboard doesn't read.       | **Change with AI**    |
| The server's version lacks the tool | Resend doesn't have this tool on this Mac.                    | **Change with AI**    |
| No rows                             | Nothing in this range. The last refresh gave no rows to show. | **Refresh**           |

When a widget had rows before, it keeps them and adds **Showing the last values.** Each source fails on its own, and the other widgets keep drawing. A widget whose sources never gave rows shows none, so a count never reads as 0 before the data came. The raw error stays with the source, in Activity's Live flow and `strukt dashboards get`.

## The spec

Version 1 of the format. A dashboard file looks like this:

```json
{
  "version": 1,
  "id": "deploys",
  "title": "Deploys",
  "refresh": "5m",
  "vars": { "site": "web" },
  "sources": {
    "web": {
      "server": "hosting",
      "tool": "list_deployments",
      "args": { "project": "{{var.site}}", "since": "{{now-7d}}", "limit": 100 },
      "read": { "from": "structured", "path": "$.deployments[*]" },
      "fields": { "at": "createdAt" },
      "link": "inspectorUrl"
    }
  },
  "widgets": [
    {
      "id": "failed",
      "type": "stat",
      "x": 0,
      "y": 0,
      "w": 3,
      "h": 1,
      "data": { "source": "web", "filter": { "state": "ERROR" }, "reduce": "count" },
      "props": { "label": "Failed deploys, 7 days", "good": "low" }
    },
    {
      "id": "latest",
      "type": "list",
      "x": 3,
      "y": 0,
      "w": 9,
      "h": 3,
      "data": { "source": "web", "sort": { "field": "at", "dir": "desc" }, "limit": 5 },
      "props": { "label": "Latest deploys", "title": "name", "status": "state", "time": "at" }
    }
  ]
}
```

| Field      | What it is                                                                               |
| ---------- | ---------------------------------------------------------------------------------------- |
| `version`  | Always `1`.                                                                              |
| `id`       | Lowercase letters, digits and dashes. It must match the file name: `deploys.json`.       |
| `title`    | Up to 80 characters. `description` is optional.                                          |
| `refresh`  | `1m` to `24h`, like `5m` or `1h`. Defaults to `5m`.                                      |
| `vars`     | Named values the arguments can use as `{{var.name}}`.                                    |
| `controls` | Up to 4 controls in the header's [range and filter bar](#controls), each bound to a var. |
| `sources`  | Up to 12 named sources: where the rows come from.                                        |
| `widgets`  | Up to 48 widgets on a 12-column grid.                                                    |

### Sources

A source is one exact call to an MCP server or an [API source](#api-sources) the project has.

- `server`: the server's id. `tool`: the tool to call, or `resource`: a resource URI the server lists, read instead of a call. Reading a resource changes nothing on the server, so it needs no read-only mark, only your confirm. A resource of type JSON reads with `structured`, any other text with `text-json` or `text-pattern`. Binary parts are left out.
- `args`: the tool's arguments. Strings may hold only these templates: `{{now}}`, offsets like `{{now-7d}}` (`m`, `h`, `d`, `w`), an offset from a range control like `{{now-var.range}}`, `{{var.name}}`, and a project environment's value like `{{env.Main.url}}` (`url`, `name` or `branch`). Nothing else builds strings.
- `read`: how to turn the result into rows.
  - `structured`: the result's structured content, at a `path`.
  - `text-json`: the text result parsed as JSON, at a `path`.
  - `text-pattern`: a pattern with named groups, like `^- (?<metric>\w+): (?<value>[\d.]+)$`, run over the text line by line. Each match is a row. No backreferences or lookarounds. A pattern gets 250 ms.
  - `model`: a small model reads the result into rows of the named `fields`, like `{ "from": "model", "fields": ["service", "state"] }`. It spends tokens. See [Reading a source with AI](#reading-a-source-with-ai).
- Paths use `$`, `.name`, `[*]` and `[0]`. No filters, no scripts.
- `fields` renames fields of each row: `{ "at": "createdAt" }`.
- `link`: the field holding each item's URL, or an http(s) template over its fields like `https://example.com/items/{{id}}`. See [Links](#links).
- `refresh` overrides the dashboard's interval for this source.
- `keep`: for tools that only return “now” (an uptime percentage, a queue length), keep each refresh's value this long, like `30d`, so a line can show it over time.

A source keeps at most 1,000 rows from one refresh. When its rows have a time field, it keeps the latest 1,000 by that field, otherwise the first 1,000 the server gave. The widget says **Shows the latest 1,000 rows**.

### Controls

`controls` puts a bar under the dashboard's header. Each control is bound to a var, and the var's value in `vars` is the default:

```json
{
  "vars": { "range": "7d", "event": "" },
  "controls": [
    { "kind": "range", "var": "range", "options": ["24h", "7d", "30d"] },
    {
      "kind": "filter",
      "var": "event",
      "label": "Event",
      "options": [
        { "value": "delivered", "label": "Delivered" },
        { "value": "bounced", "label": "Bounced" }
      ]
    }
  ]
}
```

- A `range` offers spans like `24h`, `7d` or `30d`, and its `label` is **Range** unless you give one. Use it in arguments as `{{now-var.range}}`.
- A `filter` offers named values, with **All** first. Use it in arguments as `{{var.event}}`, or in a widget's filter as `"filter": { "last_event": "{{var.event}}" }`. An empty value, **All**, keeps every row.
- The default must be one of the options (or empty for **All**). A control's var must be declared in `vars`. `{{now-var.x}}` needs a range control on `x`.
- What each person picks stays on their Mac. See [Range and filters](#range-and-filters).

### Transforms

A widget's `data` picks its rows and shapes them. They run in this order:

1. Rows: one `source`, or `merge` of two to four sources on one time axis (each row keeps its source in `_source`). A merged part can name itself with `as`, so one source can be compared with itself at two times: `{ "source": "issues", "time": "createdAt", "as": "opened" }` and `{ "source": "issues", "time": "completedAt", "as": "closed" }`.
2. `join`: add fields from another source's rows with an equal key.
3. `filter`: keep rows where every field matches a value, `{ "in": [...] }`, bounds (`gt`, `gte`, `lt`, `lte`), or a filter control's value, `"{{var.event}}"`.
4. Grouping: `bucket` a time field by hour, day, week or month (empty buckets filled, for each group too when there are at most eight), `groupBy` a field, `reduce` (`count`, `sum`, `avg`, `min`, `max`, `median`, `latest`, `first`), or a `ratio` of two reductions.
5. `sort` by a field, ascending or descending.
6. `limit`: at most this many rows.

That is the whole language.

### Widgets

Each widget has an `id`, a `type`, a place on the grid (`x` from 0 to 11, `y` from 0, `w` from 1 to 12 columns, `h` from 1 to 8 rows), its `data` and its `props`. Widgets can't overlap. Every widget has a `label` and an `empty` line for when it has no rows.

| Widget      | What it shows                                                                         | Main props                                                                              |
| ----------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `stat`      | One number that matters, with its change, a trend and an optional link                | `value`, `previous`, `unit`, `format`, `good` (high or low), `spark`, `note`, `link`    |
| `line`      | Change over time, up to four series                                                   | `x`, `series` or `group`, `area`, `yFormat`, `markers`                                  |
| `bar`       | Amounts by category or time, stacked or side by side                                  | `x`, `series` or `group`, `stacked`, `horizontal`, `yFormat`                            |
| `sparkline` | A small trend without axes                                                            | `value`, `format`                                                                       |
| `table`     | Rows with chosen columns and formats                                                  | `columns` (`field`, `label`, `format`, `status`), `statusMap`, `sort`, `limit`, `link`  |
| `list`      | A feed with title, meta, status and age                                               | `title`, `meta`, `status`, `statusMap`, `time`, `link`, `limit`                         |
| `status`    | Health at a glance: ok, warning, bad or unknown                                       | `name`, `state`, `value`, `statusMap`, `link`, `limit`                                  |
| `progress`  | Use against a limit, with a warning mark                                              | `value`, `max` or `maxField`, `format`, `unit`, `warn` (percent, 80 by default), `note` |
| `timeline`  | Events from several sources on one time axis                                          | `time`, `end`, `title`, `kind`, `kinds`, `link`                                         |
| `text`      | Static notes for whoever opens the dashboard: paragraphs, lists, bold, code and links | `markdown`                                                                              |
| `section`   | A titled divider that starts a group of widgets                                       | `title`, `note`                                                                         |

`text` and `section` take no `data`. A chart shows at most four series, and a series keeps its color when a filter drops another. Series three and four also get a dashed or dotted line and striped bars, so color is never the only cue. A chart with `group` names its lines with `group.labels`, like `{ "incidents": "Incidents", "issues": "Issues opened" }`. Hover a chart for each series' value at that point. The table button in its header shows the same data as a table.

**Each piece of data appears once.** Two widgets that show the same data (the same call, filter and fields, like a list and a table of the same items, or one count per day drawn as a line and as bars) are refused when the dashboard is proposed. Mark the second one `"repeat": true` when you want both.

**Layout.** Rows of the grid take the height of what is in them: a stat or a short list is as tall as its content, and a widget stretches to the bottom of the widgets beside it. Only charts use `h` as a height (about 92 px a row).

**Formats** (`format`, `yFormat`, a column's `format`): `number` (1,284), `percent` (the value is already a percent), `ratio` (0 to 1 shown as a percent), `duration` (milliseconds shown as 1m 52s), `money` (in `currency`, USD by default), `bytes` (1.2 MB) and `text`.

**Status tones**: `ok`, `warn`, `bad`, `run` (in progress), `off` (paused) and `unknown`. A `statusMap` maps a service's own values (`READY`, `ERROR`) to a tone. Values it doesn't list use common defaults.

## API sources

An API source reads an HTTP API that has no MCP server, like your own analytics endpoint. Add one with **Add API source**, in **Settings › Connections** (at the top or in the **API sources** header) for every project or on a project's **Connections** tab for that project. It shows under **API sources**, apart from the MCP servers.

**Add an API source** asks for:

- **Name** and **Address**, like `https://api.example.com/v1/stats`.
- **Method**: GET by default. Another method can change things, so a dashboard calls it only after you **Allow this call**, and Strukt never calls it to check or sample it.
- **Sign-in**: **None**, **Bearer token**, **Header** (a key in a header you name, like `X-API-Key`), **Basic** (a user name, with the password in your Keychain) or **Query key** (a key in a query parameter you name, like `api_key`).
- **Add custom headers** and **Add query parameters** each show a table: a key and a value per row, with a **Secret** switch that keeps the value in your Keychain. Type in the empty last row to add one. A key used twice or a value with no key is flagged on its row. A source can send several secrets at once: a bearer token, a secret header and a secret query value, say.
- **Body**: JSON, for a method other than GET.
- **Timeout, pages and refresh**: the timeout (30 seconds by default, up to 120), how to read more pages (**Follow next links**, **A cursor** or **Page numbers**, with where each page's rows are) and a default refresh.

**Review** shows the exact request, like `GET https://api.example.com/v1/stats?range=7d&signature=<secret>`, with a field for each secret. Secrets go to your Keychain. **Connect** tries a GET once, so a wrong address or key shows on its card at once. Then **What it returns** shows, from that one sample, where its rows are and each field's path and type, or why there is nothing to chart. Nothing from the sample is saved.

On a dashboard, an API source is a source like any other. Its `server` is the API source's id and its `tool` is `fetch`. `args` can only set plain query values, like a range:

```json
{
  "server": "analytics",
  "tool": "fetch",
  "args": { "query": { "since": "{{now-var.range}}" } },
  "read": { "from": "structured", "path": "$.data.days" }
}
```

A source with pages gives `{ "items": [...], "pages": 3 }`, so read it at `$.items`. Its rows go through the same transforms, so a widget can `merge` an API source with an MCP server on one time axis, or `join` them on a key. Building with AI samples it like a server's tool and charts only the fields the sample has.

A project's API source is saved in the repo's `.strukt/mcp.json` under `api`, with its secrets only named, and a teammate confirms it on their Mac like any server from the repo. A teammate's dashboard on it says **Connect Analytics to view this dashboard.** until they do:

```json
{
  "version": 1,
  "servers": {
    "analytics": {
      "title": "Analytics",
      "api": {
        "url": "https://api.example.com/v1/stats",
        "method": "GET",
        "auth": { "type": "bearer" },
        "headers": { "X-Team": "web", "X-Workspace-Key": { "secret": true } },
        "query": { "signature": { "secret": true } },
        "timeoutMs": 30000
      }
    }
  }
}
```

### Limits

- **Public addresses only.** Strukt resolves the address and refuses it when any address it points to is on this Mac, your local network, a link-local or cloud metadata address, or another private or reserved range, for IPv4 and IPv6. It connects to the address it checked, never to a second lookup. `localhost` APIs can't be used for now.
- **Every redirect and next page is checked the same way.** A redirect or a next page on another host is refused when the source has a key, so a key never goes anywhere else.
- `http` and `https` only, and no user name or password in the address. Use **Basic** instead.
- At most **5 MB** a call, all pages together, read before anything is parsed. At most **5 pages** by default and 20 at most.
- At most **30 requests a minute** per API source, pages included. A `429` with `Retry-After` waits that long. Refresh backs off like it does for servers.
- Only **JSON** is charted. A text, HTML or CSV answer shows **Nothing to chart: it didn't return JSON.**
- A `401` or `403` asks for a new key on its card. A timeout or a `5xx` shows **isn't answering**, with **Try again**.
- Its keys stay in Strukt. Agents call an API source through a tool Strukt runs itself (`api_<id>`), with the same reach as servers: a project's source in that project's spaces and chat, an app-wide one in every space and in Home. The agent passes only plain query values. Strukt adds the key, calls the API with the same checks and limits, and gives back the answer with every key taken out, even when the API echoes it. The key is never in the agent's environment, its arguments or its transcript.
- A GET runs at once. Any other method asks first: an approval card in the space's **Needs you**, or a confirmation card in the chat. Declined, nothing is sent.
- A source that is off or needs a new key isn't offered, and a call to it is refused.

## Links

A widget can open the item it shows: a deployment's page, an incident, a ticket. List items, table rows and timeline marks open their item. A stat with a `link` gets an open icon.

- Only `http:` and `https:` links are kept. Anything else (`javascript:`, `file:`, other schemes, relative paths, links with a user name or password) is dropped, and the item shows without a link.
- In a link template the scheme and host are written in the spec, so the data can never choose where a link goes.
- A link shows its host before you click. It opens in your default browser, never inside Strukt.

## Secrets and data

- No secret ever goes in a dashboard. Strukt refuses an argument or a var whose name looks like a secret (`token`, `password`, `apiKey`…) or whose value looks like a key. The server's own sign-in holds them.
- Fetched rows stay in Strukt's database on your Mac, never in `.strukt/`, and are never committed.
- A dashboard's rows reach a model only when you ask a chat about it or change it with AI. A source read with AI sends its raw result to Claude each time it changes.

## Reading a source with AI

Some servers answer in prose: a status report, a summary of open incidents. When no pattern can read it reliably, a source can use `"read": { "from": "model", "fields": [...] }`. Claude Haiku then turns the raw result into rows with exactly those fields.

- **Off by default.** A source reads with AI only when its spec says so. When building with AI, the chat says it costs tokens and asks before adding it.
- **Only when the result changes.** Strukt keeps a hash of the raw result the rows came from. A refresh that gets the same result keeps the rows and runs no model. **Test this source** runs it once.
- **Counted in usage.** Each reading is a model call in Activity, under the dashboard's project, with its tokens and cost.
- **Data only.** The model's answer must be rows of the named fields, at most 200. Anything else is dropped.
- The dashboard's header says **AI reads a result only when it changes** instead of **no AI**. Changing the fields asks for your confirm again.

## Building one with AI

The dashboard builder is a panel inside the Dashboards tab, with its own conversation about one dashboard. It runs apart from the project chat, so it works while that chat is busy. **New dashboard**, **Change with AI**, a server's **Make a dashboard**, the overview's **New dashboard** and Home's **New dashboard** all open it. For a new dashboard its steps show at the top: **Servers**, **Pick**, **Plan**.

Each dashboard keeps its own chat, and so does the dashboard you're creating. Close the panel, leave the tab or quit Strukt, and the chat is still there when you open it again, so you can go on changing the dashboard from where you left off. Once a new dashboard is built, its chat moves with it: **Change with AI** on that dashboard picks up the same conversation. **Clear chat** (the arrow in the panel's header) asks first, then forgets the conversation and starts over. The dashboard stays as it is. Deleting a dashboard deletes its chat too.

1. **Servers.** It checks the servers the dashboard needs. One that isn't added gets an **Add server** card with the exact command it runs. One that isn't ready gets its fix, like **Install uv…**. A missing key gets a field, saved to your Keychain for that server only. It never gives you steps to follow by hand.
2. **Pick.** It samples the servers' read-only tools, then offers 3 to 5 dashboards as cards. Each card says what it shows, one line on why it's worth watching, its widgets, the sampled fields it charts and the tools it reads. It offers only what the sampled fields can show: no failed chart from data without a field for failures. Pick one or more, or say what you want instead: “a dashboard of web deploys, with failures and build time”. A short question or two may follow, with answers to click.
3. The agent **samples** each call once, through Strukt, and nothing is saved. Each sample lists every field of its rows with its path and type, like `created_at time` or `meta.domain string`, and the few values of a field like a status. The agent reads the real fields from those rows. Only tools marked read-only (and not destructive) are sampled. A lookup its server doesn't mark either way is proposed without a sample, tagged **Asks first**: after **Build it**, the receipt says it asks first, and it refreshes once you **Allow this call** on the dashboard. From then on the agent can sample it too.
4. A **Dashboard plan** card shows each widget, the dashboard drawn with the rows sampled just now, and the exact calls with their refresh and calls per hour. Strukt checks the spec and samples every source before the card shows. Every field a widget names must be in the sampled rows: a proposal that charts a field the data doesn't have goes back to the agent with the fields the rows do have, and you never see it. The card lists each call's fields with their types.
5. **Build it** saves the dashboard and confirms exactly those calls, so it starts refreshing on its own. **Change the plan** puts you back in the conversation. **Not now** closes the card. The builder then closes and opens the dashboard it built.

### What the builder suggests

- **Everything a server offers.** Before it offers dashboards the builder surveys each server: it reads every tool, groups the read tools by what they read (monitors, incidents, on-call, status pages, heartbeats, logs and metrics queries…), and samples up to 16 of the read-only ones that need no arguments. Tools that need arguments (a monitor's id, a query) are listed too, and sampled once you pick them. Nothing that can change things is ever offered.
- **One view per piece of data.** Each sampled source gets the one view that fits it: a single number as a stat, a measure over time as a line, things with a state as a status list, events as a list of the latest, amounts by category as bars, the rest as a table. A second view of the same data comes only when you ask for it.
- **Comparisons.** When the data fits, it offers a few comparisons as their own picks: incidents vs issues opened per day, deploys vs incidents, a source's opened vs closed, and one source split by its state, like emails sent vs bounced. You can ask for one in the chat too: “compare incidents with new issues”.

To change a dashboard, click **Change with AI** in its header. The project chat can build and change dashboards too, with the same cards. The agent proposes the change as a card listing the widgets added, changed and removed, with the result drawn on sampled rows. A new default in the range and filter bar shows as its own row, like **~ Range 24 hours, was 7 days**. **Apply** saves it and confirms its calls as they are now. **Discard** drops it.

## Editing by hand

Click **Edit** on a dashboard.

- **Layout**: drag a widget to move it, and drag its corner to resize it on the 12-column grid. Arrow keys move a selected widget one step, or change its width and height.
- **Add widget** opens **Add a widget**: pick a component from the catalog (dashboards are built only from these), a server and one of its read-only tools, and which fields of the rows it shows. You can change everything later in the inspector.
- Select a widget to open the inspector: its **Component**, place (column, width, height), **Props**, **Link**, and its **Source**: the server, a read-only tool, its **Arguments**, how to **Read the result** (structured, or a pattern), the **Link for each item**, its **Refresh** and how rows are shaped. **Test this source** runs it once and shows the rows. **Remove widget** takes it off. **Undo** brings it back.
- **View JSON** shows the spec itself, checked as you type: “Valid. Changes apply to the layout as you type.”
- **Undo** (⌘Z) and **Redo** (⇧⌘Z) work across your changes. **Save** writes the file. **Cancel** asks before it drops unsaved changes.

Saving checks the spec and writes `.strukt/dashboards/<id>.json`. The file then shows in **Saved in the repo** until you add it to the config space and commit it there. **Delete** asks first, with **Keep it** and **Delete dashboard**.

A changed source needs your confirm again before it refreshes: a bar says how many calls wait, with **Review the calls**. The confirm dialog, **Confirm** followed by the dashboard's name and **calls**, shows each server and tool. A server's read-only marks are its own word, so confirm only servers you trust.

You can also edit the file in any editor. A file that doesn't match the spec shows **This dashboard can't be read** and what's wrong, like `widgets.2.w: Goes past column 12`.

## Dashboards in Home

**Home › Dashboards** holds dashboards that span projects: production of every app, incidents across repos, support tickets from a tracker added for the whole app.

- **Sources name their project.** A source that reads a project's server carries that project's id (`"project": "prj_…"`), and Strukt reaches the server through that project, with its own sign-in. A server added for the whole app needs no project. The same server in two projects is two sources, each with its own refresh and errors.
- **Picking a server.** In **Add widget** and the inspector, the **Server** list shows the servers added for the app under **App-wide**, then each project's own servers under the project's name. Only servers that are on and confirmed are offered, and only their read-only tools.
- **The list** shows the dashboards **On this Mac** first, with **New dashboard** (recommended in Home's chat) and **Blank dashboard**, then **In projects**: every project's dashboards. Opening one of those goes to that project's page.
- **The header** has **Refresh**, **Change with AI**, **Edit** and **Export**, which opens Settings › Advanced. Under it, **Sources** lists each server with its project, or **app-wide**.
- **Building with AI** happens in the builder inside Home's Dashboards. It sees the servers of every project and the app, samples only read-only tools (unmarked lookups ask first), and shows the same Dashboard plan card.
- **Copying between a project and Home.** A project dashboard's menu has **Copy to Home**. An app dashboard's has **Copy to a project**. Into Home, each source gets the project's id, so it keeps reading that project's servers. Into a project, sources lose that id again. The dialog offers only the project the sources name, or any project when they read only servers added for the app. A dashboard whose sources read servers of more than one project can't go into a project, since a project's dashboard reads only its own servers and the app's. The copy keeps its id unless that id is taken where it lands, in which case it gets `-2`, `-3` and so on. A project's copy shows in **Saved in the repo**. Confirmations never come with a copy, so you confirm its calls where it lands.
- **Stored on this Mac**, in Strukt's data folder, unless you [connect a repo](#homes-dashboards-in-a-repo) for them. **Export settings** carries each app dashboard's spec (never its values) with the projects its sources use, by repo and app folder. **Import** shows each new or different dashboard in the preview, adds new ones, updates the ones with the same id and keeps the rest of yours. A dashboard whose project isn't on the other Mac waits until you add the project and import again. Approvals stay per Mac, so confirm the calls there.

## Sharing dashboards

### A project's dashboards

A project's dashboard is shared once it's committed. A change to what it shows is reviewed like code, so it goes in the repo's [config space](strukt-folder.md#the-config-space) instead of the main checkout.

- **Small edits** save in the main checkout as before and show in **Saved in the repo**: a rename, a description, moving or resizing widgets, and a widget's own words (its label, note, empty line, a section's title, a text widget's text).
- **Structural changes** go in the config space: a widget added or removed, a widget's component, data or other settings, a source, the refresh, a default, or the range and filter bar. Saving asks **Add this change to …?** (or **Start a config space with this change to …?**) and lists what changed. **Add to the config space** writes the file there, not committed yet, and the brief says what changed. You can pick another open space of the project instead.
- A bar under the header says where the change waits. You commit it in that space with the rest of the config. **Open a draft PR** opens the usual dialog once it's committed. **Open the space** goes there. Editing it again, or **Change with AI**, starts from the space's version.
- A dashboard you haven't committed yet saves in the main checkout. Its toolbar then has **Add to the config space** (or **Start a config space**) for its file, in place of **Saved in the repo**.
- After the PR is merged and you pull, the new calls wait for your confirm on your Mac.

### Home's dashboards in a repo

**Connect a repo for Home dashboards**, at the top of Home's dashboard list, shares Home's dashboards with your team through one repo.

1. Pick one of your repos on GitHub, paste `owner/name` or a link, or **Create a repo**. The card says what happens before you **Connect**.
2. Strukt clones it into its data folder, never inside a project. A new empty repo gets one first commit with a README.
3. Home's dashboards are then the repo's `dashboards/<id>.json`, in the same format. `projects.json` names each project by its repo and app folder, so each Mac reads it through its own copy of that project. A teammate without the project sees **Connect … to view this dashboard.**
4. Your dashboards on this Mac wait for you to share them.

Each change asks first. After you save one, **Share this change with your team?** says what happens. **Commit and open draft PR** commits it on its own branch, pushes it and opens a draft PR. **Keep it on this Mac** keeps it for you only, with a bar and **Share…**. Strukt never merges, approves or marks a PR ready.

The bar under a dashboard's header says where your change is:

- **Only on this Mac.** Not shared yet.
- **Waiting for review in PR #…** Your team sees it once it's merged.
- **… changed on main while yours waited.** **Keep mine** merges main into your PR's branch and keeps your version. **Take theirs** drops your change.
- **PR #… was closed without merging.** **Share again** or **Drop it**.

Strukt fetches the repo every 5 minutes, less often while you're away or in low-bandwidth mode, never offline, and when the window comes back to the front. **Fetch now** is in the repo's menu. **Disconnect** removes the clone and changes you didn't share, and Home goes back to the dashboards on this Mac.

Nothing private goes in the repo: no fetched values, approvals, your own range and filter, or anything that looks like a key or token. A change with one is refused and nothing is pushed.

## From the command line and the terminal dashboard

```sh
strukt dashboards list --project-id <id>
strukt dashboards get --project-id <id> --dashboard-id deploys
strukt dashboards approve --project-id <id> --dashboard-id deploys
strukt dashboards refresh --project-id <id> --dashboard-id deploys
strukt dashboards unmarked-call --project-id <id> --dashboard-id deploys --source-id web
strukt dashboards allow-unmarked --project-id <id> --dashboard-id deploys --source-id web --hash <hash>
strukt dashboards set-view --project-id <id> --dashboard-id deploys --vars '{"range":"24h"}'
```

`strukt dashboards files list`, `save` and `remove` work on a project's spec files. `strukt dashboards changes list`, `save` and `commit` work on changes in spaces, and `strukt dashboards repo status`, `connect`, `fetch`, `share`, `resolve` and `disconnect` on Home's shared repo. `strukt dashboards copy --from <id> --dashboard-id deploys` copies a project's dashboard into Home, and `--to <id>` without `--from` copies one of Home's into a project. Leave out `--project-id` for app dashboards. `get` reads the cache and calls nothing. `strukt home dashboard` starts building an app dashboard in Home's chat. Home asks you before it confirms or refreshes a dashboard. In the terminal dashboard's Home view, `g r` refreshes, `g a` confirms and `g d` builds an app dashboard with AI. See the [command line reference](reference/cli.md#strukt-dashboards).
