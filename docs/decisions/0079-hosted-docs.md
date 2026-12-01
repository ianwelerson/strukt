# 0079: Hosted docs at docs.strukt.app

Status: accepted on 30 November 2026.

## Decision

1. **Its own site.** The documentation for every product lives at `docs.strukt.app`, built from `apps/docs` with Fumadocs on Next.js as a static export. It is served from Cloudflare static assets with no Worker code, like `strukt.app` (ADR 0031). strukt.app's own `/docs/` pages are gone, and its Worker sends `/docs/*` to the new site.
2. **One site, a section per product.** Strukt for Mac, Strukt for Orca and Strukt Skills each have a section with its own sidebar and a switcher between them. `.strukt/` has a page of its own, since every product reads it.
3. **Pages written for the site.** The pages in `apps/docs/content/docs/` started from `docs/user` and are edited there. `docs/user` stays the Mac app's built-in Help, unchanged. The reference pages (settings, CLI, terminal dashboard keys, shortcuts, the Orca plugins' reference) come from the same generated sources.
4. **The tone.** The site says what each product is and does today. No plans, no features that aren't there and no reasons for them. Where a product has no release, it says so once, with how to run it now.
5. **Host apps.** ADR 0071 applies to the docs site as to the website: Orca is named in its own section, and in the docs home page's product card, table row and site description, as on the website's home page. Claude is named in the Skills section. The Skills pages name the other products by their product names (Strukt for Mac, Strukt for Orca), as `docs/user/skills/` does. The Mac section names no host app.

## Why

- The products grew past one guide. A site with search, a product switcher and short pages per topic is easier to find things in than one long Markdown folder.
- A static export keeps hosting free and simple, with search built at build time.

## Consequences

- A change to how something works updates its page in `apps/docs` along with `docs/user` when the Mac app's Help covers it.
- The Mac app's Help and the hosted docs can read differently in places. The app is the reference for behaviour (ADR 0030).
