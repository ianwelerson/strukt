# acme-shop

A mock shop used to try the Strukt plugins in Orca. Nothing here is real: the "acme-ops" MCP
server (`scripts/acme-ops-mcp.mjs`) makes up deploys, incidents and metrics from the date.

- `.strukt/project.json`: the checks command Strukt runs before an agent may push.
- `.strukt/workflows/ship-small.yaml`: this project's own workflow.
- `.strukt/mcp.json`: the acme-ops server the dashboards read.
- `.strukt/dashboards/*.dashboard.json`: two dashboards. Open one in Orca and pick "Dashboard".
