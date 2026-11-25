# 0070: Strukt is a toolset with products

Status: accepted on 25 November 2026.

## Decision

1. **Strukt is open-source tooling for developers who code with AI agents**, not one app. Its tagline is "Give your agents some structure."
2. **One core, several products.** `packages/` is the core: the queue, workflows, the memory governor, dashboards, providers, the UI kit and the `.strukt/` formats. A product runs the core in one place:
   - **Strukt for Mac** (`apps/`): the macOS app, in development.
   - **Strukt for Orca** (`plugins/orca/`): three plugins (Engine, Dashboards, Editor), the first product to ship.
   - More can follow, each in its host's own folder (ADR 0071).
3. **The `.strukt/` folder is the contract.** Every product reads and writes it with the core's own parsers (`packages/shared`), so a team can mix products and see the same workflows, dashboards and connections. Shared project settings have typed reads and writes (`packages/shared/src/projectSettings.ts`).
4. **Words.** "Strukt" is the core. A product is named in full ("Strukt for Mac", "Strukt for Orca") when it's one product. Shared docs and the site use the same six things Strukt structures, in the same order: agents, queue, workflows, memory, production, you.
5. **Per-product docs.** The README has a Products table and a section per product. Each product has its own user guide, changelog and release (ADR 0072).

## Why

- The Mac app takes a long time to finish, while the core already runs inside Orca as plugins. Shipping the core where developers already work gets it used sooner.
- One core keeps every product's behavior the same: the plugins import the core from source instead of copying it.

## Consequences

- The Mac app keeps its name in the app itself ("Strukt") and is "Strukt for Mac" in the repo, the site and the README.
- The Mac app's in-app Help stays the Mac app's guide (`docs/user/`). Other products' guides live in their own folders (`docs/user/orca/`) and are left out of the Mac app's Help.
- The build plan gets a Products and hosts section.
