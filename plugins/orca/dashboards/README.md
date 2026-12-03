# Strukt Dashboards

Deploys, errors and incidents in an Orca tab, next to the code that causes them. Describe a dashboard and AI builds it on real data from your MCP servers and HTTP APIs, or build it by hand. Each one is a file in `.strukt/dashboards/`, so your team reviews and shares it like code. Part of [Strukt for Orca](../../../docs/user/orca/README.md).

**Alpha.** It works end to end, and it may still change. Feedback and bug reports are welcome in the [repo's issues](https://github.com/ianwelerson/strukt/issues).

Guide: [Strukt Dashboards](../../../docs/user/orca/dashboards.md). Access it asks for: [reference](../../../docs/user/orca/reference.md#strukt-dashboards).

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
