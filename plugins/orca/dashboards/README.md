# Strukt Dashboards

Deploys, errors and incidents in an Orca tab, next to the code that causes them. Describe a dashboard and AI builds it on real data from your MCP servers and HTTP APIs, or build it by hand. Each one is a file in `.strukt/dashboards/`, so your team reviews and shares it like code. Part of [Strukt for Orca](https://docs.strukt.app/orca).

**Alpha.** It works end to end, and it may still change. Feedback and bug reports are welcome in the [repo's issues](https://github.com/ianwelerson/strukt/issues).

Guide: [Strukt Dashboards](https://docs.strukt.app/orca/dashboards). Every setting and command: [reference](https://docs.strukt.app/orca/reference#strukt-dashboards).

## Access and what it runs

Strukt Dashboards is a `trusted-worker` plugin because it connects to your MCP servers and APIs and keeps their secrets, which a panel alone can't do. The files in `dist/` are built, unminified, from the [source in this repo](https://github.com/ianwelerson/strukt/tree/main/plugins/orca/dashboards), and each release commit names the commit it was built from.

| Access             | What Strukt Dashboards uses it for                                                        |
| ------------------ | ----------------------------------------------------------------------------------------- |
| `workspace:read`   | List your projects and workspaces to find each repo's `.strukt/dashboards/`               |
| `workspace:write`  | Open a dashboard in its own tab, and the workspace Build with AI works in                 |
| `workspace:create` | Make the workspace Build with AI works in, when you start a build                         |
| `agent:launch`     | Start the agent that builds or changes a dashboard, when you ask                          |
| `agent:read`       | Hear when that agent finishes, to show its plan                                           |
| `terminal:send`    | Send your notes to that agent, and close its terminal when the build ends                 |
| `storage:own`      | Remember the calls you confirmed, per project, so a refresh doesn't ask again             |
| `secrets:own`      | Keep each connection's keys and sign-ins, per project, in Orca's encrypted plugin secrets |

What the worker runs and sends:

- **Your MCP servers and HTTP APIs**, as `.strukt/mcp.json` lists them. A connection that came with the repo runs nothing and gets no secrets until you allow that exact entry in **Connections**. A refresh makes only the calls you confirmed, and a tool that can change things is refused.
- **Its MCP server** in `mcp/`, which the build agent runs for the builder's tools.
- **Sign-in with OAuth** opens your browser at the server's own sign-in page. Strukt's client details are at `strukt.app/oauth/mcp-client.json`.

Nothing else goes over the network, and no telemetry.

## Develop

```bash
pnpm --filter @strukt/orca-dashboards build      # dist/: the worker, the panel and the dashboard editor
pnpm orca:test dashboards
orca plugin dev load plugins/orca/dashboards
```

| Where                              | What                                                                              |
| ---------------------------------- | --------------------------------------------------------------------------------- |
| `src/worker/main.ts`               | Dashboards, refreshes and Strukt's safety rules, connections, every panel request |
| `src/worker/ai.ts`                 | Build and Change with AI: the launch, the builder's tools, the plan card          |
| `src/worker/keep.ts`               | Keeps what you didn't ask to remove                                               |
| `src/worker/connections.ts`        | MCP and API connections through Strukt's provider code, secrets per project       |
| `src/editor`, `src/panel-html.tsx` | The dashboard editor (Strukt's builder) and the panel                             |
| `mcp/dash-mcp.mjs`                 | The builder's MCP server the agent runs                                           |

Data lives in `~/Library/Application Support/strukt-orca/dashboards`. Secrets live in Orca's encrypted plugin storage.
