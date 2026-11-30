# 0071: Host apps under plugins/<app>/

Status: accepted on 25 November 2026. Widens the naming rule in AGENTS.md and `docs/original-work.md` for host apps only. ADR 0077 applies the same rule to Strukt Skills in `skills/`.

## Decision

1. **Layout.** A product that runs inside another app lives in `plugins/<app>/`, one folder per plugin and a `shared/` folder: `plugins/orca/{engine,dashboards,editor,shared}`. Each plugin is a workspace package (`@strukt/orca-strukt`) that imports the core from source (`@strukt/<package>/<file>`). No submodule, no mirror repo.
2. **Layers.** The plugins sit above every app and package in `tooling/layers.json` (shared 7, plugins 8). The core never imports a product.
3. **Naming a host app.** An app Strukt runs inside may be named where Strukt runs in it, and only there:
   - its folder `plugins/<app>/`,
   - its user guide `docs/user/<app>/`,
   - the README's products table and section, and the product's name in issue and PR templates,
   - its page on the site, and its product card, links, screenshots and its button with the app's name and logo on the site's home page,
   - the ADRs and plan sections about it.

   It's never compared with Strukt or anything else, and never named in `packages/`, in the Mac app or in its Help.

4. **The host's own code.** The host's plugin typings are used as its license allows, kept in `plugins/<app>/shared/` with their license noted (Orca's are MIT, in `plugins/orca/shared/orca-types`).
5. **The host seam.** What depends on where the core runs (workspaces, agents, terminals, storage, secrets, settings, memory readings, signals) goes behind a host interface in the core. Until it exists, each plugin is that host for itself (`plugins/orca/strukt/src/worker/governor.ts` hosts the governor runtime).

## Why

- Building the plugins next to the core means one change can fix both, and no copy drifts.
- A product inside another app can't be described without naming the app. The rule stays strict everywhere else.

## Consequences

- The plugins' guide is excluded from the Mac app's Help bundle (`apps/ui/src/help/guide.ts`).
- The plugins ship no binary: memory and processes come from macOS tools.
