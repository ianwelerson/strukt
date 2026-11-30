# Strukt Skills

Skills for Claude that run Strukt's core where a developer already works (ADR 0077). Each skill is a workspace package that imports the core from source and builds into one folder, the same folder every install route ships.

| Package                     | What                                                                                  |
| --------------------------- | ------------------------------------------------------------------------------------- |
| [`shared/`](shared)         | The dashboard engine for a browser page, the worker pattern runner, the skills' build |
| [`dashboards/`](dashboards) | Strukt Dashboards: a repo's dashboard spec as a live Claude artifact                  |

Guide: [Strukt Skills](../docs/user/skills/README.md).

## Develop

```bash
pnpm skills:build                                        # skills/<skill>/dist/<skill>
pnpm --filter @strukt/skills-dashboards test             # the page in jsdom, the checks, the build
pnpm --filter @strukt/skills-shared test                 # the same rows as the core, the pattern runner
pnpm release:skills dashboards 0.1.0 --dry-run           # every release check, nothing changed
```

Rules every skill keeps:

- Nothing from `packages/` is copied in. What a skill and another product both need moves into `packages/`.
- A browser page bundles `@strukt/shared` through the narrow shim in `shared/src/shims/shared.ts`: no zod, no Node.
- Tests use mocks only (the acme-shop project and its acme-ops server), no AI tokens and no real connector calls.
- Built files are unminified, with no source maps, and come with a LICENSE and third-party notices.
