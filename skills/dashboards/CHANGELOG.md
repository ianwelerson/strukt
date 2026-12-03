# Changelog

Strukt Dashboards, the skill for Claude. Versions follow this skill's own releases (`skills-dashboards-v<version>`).

## Unreleased

- **Uploads to claude.ai.** The skill’s description no longer has angle brackets, which an upload refuses.
- **Plugin directories.** The marketplace entry names its author, a category and keywords.

## 0.1.0-alpha.1

The first release.

- Publishes a repo's `.strukt/dashboards/<id>.json` as a private Claude artifact that runs Strukt's own dashboard engine and the UI kit's widgets.
- Each source is a watched call of the viewer's own connector, refreshed on the spec's refresh, with Refresh to read everything now.
- Writes or changes a spec with you first, learning each source's shape from one read-only call.
- Checks before publishing: the spec, read tools only, no secrets, a connector for each server, values for `{{env.*}}`.
- Sources read with AI use the viewer's Claude plan. `keep` sources keep each viewer's history while the page is open.
- Install as app in the Claude desktop app.
- Works in a repo that has never used Strukt. It sets up `.strukt/`, keeps `.strukt/local/` out of git, and with a yes adds each server to `.strukt/mcp.json` so Strukt for Mac and Strukt for Orca open the same dashboard.
- Works in light and dark, and at phone width.
