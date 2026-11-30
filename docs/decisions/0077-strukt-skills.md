# 0077: Strukt Skills

Status: accepted on 29 November 2026. Adds a third product next to Strukt for Mac and Strukt for Orca, and widens ADR 0071's naming rule to it.

## Decision

1. **A product of skills.** Strukt Skills are skills for Claude that bring the core's features to a developer working in Claude Code or the Claude apps. The first is Strukt Dashboards: it turns a repo's `.strukt/dashboards/<id>.json` into a private Claude artifact that runs Strukt's own dashboard engine, reads each source through the viewer's connectors, and can be installed as a desktop app. More skills follow, one at a time.
2. **Layout.** Skills live in `skills/` at the repo root, one workspace package per skill (`skills/dashboards`, `@strukt/skills-dashboards`) and `skills/shared` (`@strukt/skills-shared`). A skill imports the core from source (`@strukt/<package>/<file>`), and never copies it. `tooling/layers.json` puts `skills-shared` at 9 and each skill at 10, above the Orca plugins.
3. **The engine in a page.** A page bundles the core's read rules, transforms, templates and var binding, and the UI kit's widgets with React. It leaves zod out: the skill parses the spec before publishing, and the page imports the spec's zod-free part (`packages/shared/src/dashboards/basics.ts`). `text-pattern` reads run in a Web Worker the page stops after 250 ms, through the core's `PatternRunner`, so `read.ts` holds no Node import.
4. **Read only, no secrets.** A page declares only the tools its sources call, and only read tools. Each viewer's connectors bring their own sign-in, and a page never holds a token or fetched data. Which connector reads each spec server, environment values and published links stay in `.strukt/local/`, never in the spec.
5. **Install routes.** One built folder per skill ships three ways, from a `release/skills` branch (no history of `main`): a Claude Code plugin marketplace (`.claude-plugin/marketplace.json`, the `strukt` plugin at the branch root), `npx skills add` with `skills-lock.json`, and a zip for a claude.ai upload attached to the GitHub release. `pnpm release:skills <skill> <version>` builds, checks and tags it `skills-<skill>-v<version>` (ADR 0072).
6. **A way into Strukt.** A skill needs nothing else from Strukt. In a repo that has never used it, a skill sets up `.strukt/` itself (the generated `.gitignore` first) and writes only the files Strukt for Mac and Strukt for Orca read, so what it makes opens there unchanged. The dashboards skill adds each server a spec reads to `.strukt/mcp.json` as a URL each person signs in to, after the developer says yes, and never changes an entry already there. The connector each server maps to in Claude stays in `.strukt/local/`.
7. **Naming Claude.** Claude is the host app of this product, so ADR 0071's rule applies: Claude may be named in `skills/`, `docs/user/skills/`, the README's products table and section, the site's skills page, its home-page card and the home page's FAQ, `AGENTS.md`'s product list, the skills release tooling (`tooling/scripts/*skills*.mjs` and its test), and the ADRs and plan sections about it. It's never compared with anything, and never named in `packages/`, in the Mac app or in its Help.

## Why

- A dashboard spec is already a portable file. Running it where a developer already works, on their own connectors, makes it useful without the Mac app or Orca.
- The same engine in every product means a spec reads the same everywhere. Shims for the browser would drift. A core that runs in a browser doesn't.

## Consequences

- `docs/user/skills/` is excluded from the Mac app's Help bundle, like `docs/user/orca/`.
- A page refreshes only while it is open. `keep` history grows only then.
- A source read with AI uses the viewer's Claude plan. The skill says so before it publishes one.
- The Mac app's exact-call grant for tools with no read-only mark stays a Mac and Orca feature. A page asks the developer to confirm such a tool is a read before it is published.
