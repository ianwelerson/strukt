---
name: strukt-dashboards
description: Build a dashboard of a developer's connectors (Linear, GitHub, Sentry and the like) as a live Claude artifact that refreshes while open and installs as a desktop app, kept in the repo as a Strukt dashboard spec (.strukt/dashboards/<id>.json). Works in any repo, with or without Strukt. Use when someone asks to make, publish, share or install a dashboard, to open a Strukt dashboard in Claude, or to change a published one ("add a chart of errors per day").
license: MIT
metadata:
  version: '0.1.0-alpha.1'
  engine: '0184f9c80728'
  spec-version: '1'
  homepage: https://strukt.app/skills
---

# Strukt Dashboards

A Strukt dashboard is a JSON spec in the repo: sources (one exact call of a connector's tool each), and widgets on a 12-column grid that show those sources' rows. This skill publishes a spec as a private Claude artifact. The page runs Strukt's own dashboard engine, reads each source through the viewer's connectors on the spec's refresh, and offers Install as app in the Claude desktop app.

The developer needs nothing else from Strukt. A repo that has never used it gets its `.strukt/` folder from this skill, and the files it writes are the ones Strukt for Mac and Strukt for Orca read: the spec in `.strukt/dashboards/`, and each server it reads in `.strukt/mcp.json`. Once they are committed, either one shows the same dashboard and can change it.

Paths below are relative to this file's folder. The scripts need Node 20 or newer and nothing installed. Each prints one JSON object.

## What you need from the session

- The Artifact tool, to publish. Without it, stop and say the skill publishes from Claude Code or the Claude app.
- The connectors the dashboard reads, connected in this session. Their tools appear as `mcp__<server>__<tool>`.

## The seven steps

### 1. Find or write the spec

Use `.strukt/dashboards/<id>.json` when it exists. When the ask is new, write one at the root of the repo, creating `.strukt/dashboards/` when the repo has no `.strukt/` yet:

- Read `references/spec.md` for the spec's shape and `references/widgets.md` for the widgets. `references/spec.schema.json` is the full schema.
- One view per piece of data: a count is a stat, a series over time a line, things with a state a status list, a list a list or a table. Don't show the same call and fields twice.
- Sources read read-only tools only.
- Before writing the file, show a short plan: each source (connector, tool, arguments, refresh) and each widget (kind, label, what it shows). Write the file only after the developer agrees.

When changing a dashboard, keep everything the developer didn't ask to remove. Change only what they asked for.

### 2. Learn each source's shape

- Take argument names from the tool's input schema in this session. Never guess them.
- Learn the result's shape from one real call of the read-only tool, with the spec's arguments. Never call a tool that writes, to learn anything.
- Pick the read rule from what came back: `structured` when the result has structured content, `text-json` for JSON in the text, `text-pattern` with named groups for plain text. `model` spends the viewer's Claude usage on every changed result: use it only when nothing else reads the result, and only after the developer agrees to it.
- What you saw teaches you field names. Never copy observed values into the spec, the page or anything you write.

### 3. Map each server to a connector

The spec names servers by id (`linear`). The page calls a connector by the name viewers see in claude.ai (`Linear`). A session's tool `mcp__claude_ai_Linear__list_issues` is the connector `Linear`. A server from the repo's `.strukt/mcp.json` that runs on the developer's computer is `host:<name>`, and works only in the Claude desktop app.

Pick spec server ids that say what the server is (`linear`, `sentry`): lowercase letters, numbers and dashes. When `.strukt/mcp.json` already names the server, use its id.

Run `node scripts/local-state.mjs <spec> show`. For each server without a connector, offer the session's connectors, ask when the match isn't clear, then save it:

```bash
node scripts/local-state.mjs .strukt/dashboards/ops.json connector linear Linear
```

The state lives in `.strukt/local/skills/dashboards.json`, which is never committed. A spec that uses `{{env.<Name>.url}}` needs that environment's values too: `local-state.mjs <spec> env Main https://example.com main`.

Then make sure Strukt for Mac and Strukt for Orca can read the same servers:

```bash
node scripts/repo-config.mjs .strukt/dashboards/ops.json show
```

It writes `.strukt/.gitignore` when the repo has none (it keeps `.strukt/local/` out of git) and lists in `missing` the servers `.strukt/mcp.json` doesn't name. For each, find the server's MCP URL: from `claude mcp get <name>` in Claude Code (take the URL only, never a header or a token), or from the service's own docs. Show the developer each server with its URL, say the file is committed and shared with the repo, and on a yes add it:

```bash
node scripts/repo-config.mjs .strukt/dashboards/ops.json server linear https://mcp.example.com/mcp Linear
```

Each person signs in to it in Strukt. An entry already in the file is never changed. When a URL isn't known, skip that server and say Strukt asks for it when the dashboard is opened there. The page doesn't need these entries.

### 4. Check

Write the tool marks you know from this session (`readOnlyHint`, `destructiveHint`) to a JSON file in your scratch folder, keyed `server/tool`, then:

```bash
node scripts/check-spec.mjs .strukt/dashboards/ops.json --tools <scratch>/marks.json
```

Fix each problem it lists. A tool with no read-only mark needs the developer to confirm it only reads: show its name and description, ask, and on a yes run `local-state.mjs <spec> confirm-read <server> <tool>`. Never confirm one yourself, and never publish a tool marked as writing.

### 5. Build

```bash
node scripts/build-page.mjs .strukt/dashboards/ops.json --out <scratch>/ops-page --tools <scratch>/marks.json
```

It writes `index.html` (the spec, the connector map and a build stamp) and copies `page.js` and `page.css` next to it. It prints `file_path`, `files`, `capabilities`, `title`, `icon` and `url` (the link it was published to before, or null).

### 6. Publish

Call the Artifact tool with:

- `file_path`: the printed `file_path`.
- `files`: `{"page.js": <files["page.js"]>, "page.css": <files["page.css"]>}`.
- `capabilities`: exactly the printed `capabilities`. Never add a tool or a connector.
- `icon`: `chart` on the first publish. `url`: the printed `url` when it isn't null, so the link keeps working.

If the publish result names a connector differently from the one you saved, save the name it uses (step 3), build again and publish to the same URL. Then save the link:

```bash
node scripts/local-state.mjs .strukt/dashboards/ops.json published ops https://claude.ai/artifact/…
```

### 7. Hand over

Give the link and say, in a few short lines:

- It's private. Open it in Claude and allow each connector once.
- It refreshes while it's open, on the spec's refresh, and Refresh reads everything now.
- In the Claude desktop app, Install as app gives it its own window.
- Sharing works: each viewer sees their own data through their own connectors.
- With a `model` source: reading it uses the viewer's Claude usage when its result changes. With a `keep` source: history is kept for each viewer and grows only while the page is open.

- The spec and `.strukt/mcp.json` are the repo's. Committed, they open the same dashboard in Strukt for Mac and Strukt for Orca. `.strukt/local/` stays on this computer.

Say what you checked and what you didn't (you can't open the page as a viewer). Offer to change it. A changed spec file, from this skill or from Strukt, is published to the same link.

## Rules

- Write only the spec, `.strukt/mcp.json` (with a yes) and what the scripts write. Leave every other file in `.strukt/` as it is.
- Read only. A page declares only the tools its sources call, and only read tools.
- No secrets anywhere: not in the spec, the page or the local state. Connectors bring each viewer's own sign-in, and the page never sees a token. An HTTP API with a key needs an MCP server in front of it.
- No fetched data in the spec, the page, the repo or a test.
- Don't write the page by hand or change `page.js`. Change the spec and build again.
- Publish private. Don't share or pin the artifact unless the developer asks.
