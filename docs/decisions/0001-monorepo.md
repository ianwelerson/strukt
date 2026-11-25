# 0001: One monorepo for the app, the site and shared packages

Status: accepted on 4 November 2026

## Decision

Strukt lives in one repository managed with **pnpm workspaces** and **Turborepo**:

```
apps/desktop   Electron app (daemon, UI, editor frames, CLI live as packages it bundles)
apps/site      landing page and docs site
apps/mvp       interactive UI mock (static)
packages/*     shared code: brand, ui-kit, api contract, core, providers, …
```

## Why it fits

The desktop app and the site have different build and release paths, and a monorepo handles that well:

- **Each app builds on its own.** Turborepo runs only the tasks of what changed (`turbo run build --filter=...[origin/main]`), with caching, so a site edit never rebuilds Electron.
- **Shared pieces exist once.** The site and the app use the same brand assets and, later, the same `@strukt/ui-kit` tokens, so the landing page looks like the product.
- **One PR can change both.** A new feature and its docs page ship together.
- **The plan already assumes it.** D0 adds about 20 internal packages (`api`, `core`, `providers`, …) that only make sense in one workspace.

## How each part builds and ships

| Part        | Build                                                                                                                                  | Where it goes                                                                                                                                 | Trigger                               |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| Desktop app | Electron Forge + Vite on a **macOS** GitHub Actions runner (arm64 and x64), then sign (Developer ID), notarize (notarytool) and staple | **GitHub Releases** (DMG + ZIP). The app updates itself through `update.electronjs.org`, which reads those releases                           | Pushing a tag `v0.4.0` (ADR 0016)     |
| Site        | Static Astro build                                                                                                                     | Vercel or Cloudflare Pages, project root `apps/site`; builds skipped when nothing under the site or its packages changed (`npx turbo-ignore`) | Every push to `main`; previews on PRs |
| UI mock     | None (static HTML)                                                                                                                     | Optional: same static host as the site under `/mock`, or GitHub Pages                                                                         | Push to `main`                        |
| Packages    | Built as dependencies of the apps                                                                                                      | Not published to npm for now                                                                                                                  | Not needed                            |

Versioning: **Changesets** keeps independent versions per app (`desktop` can be at 0.9 while the site has no version) and writes the release notes the in-app "What's new" shows.

The site's Download button links to the latest desktop release on GitHub, so the two stay connected without sharing a build.

## Consequences

- CI needs two kinds of runners: Linux for lint, tests and the site; macOS for the desktop build and its end-to-end tests.
- Signing secrets (Apple certificate, notarization credentials) live only in a protected GitHub environment used by the release workflow.
- The site and the desktop app must not import each other; they share only `packages/*`.
