# Strukt site

strukt.app, the site for every Strukt product. Static Astro site.

```bash
pnpm --filter @strukt/site dev      # http://localhost:4200
pnpm --filter @strukt/site build    # writes apps/site/dist
```

- `src/pages/index.astro`: the home page, every product on one line. `src/pages/orca.astro` and `src/pages/app.astro`: a page per product. `src/pages/docs/`: the user guide.
- `src/layouts/Site.astro`: the head, header and footer every product page shares. `src/styles/site.css`: the look, dark only.
- `public/shots/`: screens from the real app running the demo workspace (`pnpm demo:seed`, then the app with `STRUKT_DEMO=1`), captured at 1280×800 and 2x as WebP. `public/shots/orca/`: the plugins in Orca on the mock project. Re-capture them when the screens change.
- Brand assets come from `@strukt/brand`.
- `src/components/Tour.astro`: the screenshots under each hero, one tab per screen. Every picture is in the page, and the script only switches which one shows.
- Docs links go to the guide on GitHub (`docs/user`), behind `GITHUB_OPEN` like the other GitHub links.
- Fonts: Geist and Geist Mono from Google Fonts.
- `src/downloads.ts`: the Download for Mac buttons, for Macs with Apple silicon. They link `https://downloads.strukt.app/latest?mac=arm64`, which redirects to the newest DMG.
- `src/links.ts`: every link to GitHub. With `GITHUB_OPEN` off, each one shows disabled, and its button says Coming soon.

## Opening downloads

Set `DOWNLOADS_OPEN` in `src/downloads.ts`. The buttons then open once the downloads Worker lists a release (`https://downloads.strukt.app/latest.json`). The build checks once, and the browser checks again on every visit, so a new release never needs a site change. See `docs/releasing.md` and `infra/downloads/`.

## Deploying (Cloudflare)

The `strukt-site` Worker serves `dist/` on strukt.app, and sends www.strukt.app there ([ADR 0031](../../docs/decisions/0031-the-website-on-cloudflare.md)). Its config is `wrangler.toml`, and `worker/index.ts` only handles the www redirect.

- **On a push to main:** Cloudflare Workers Builds builds and deploys it when `apps/site`, `packages/brand`, `packages/shared` or `pnpm-lock.yaml` changed. Its settings are in `docs/releasing.md`.
- **By hand:** `SITE_URL=https://strukt.app pnpm --filter @strukt/site build`, then `npx wrangler@4.158.0 deploy --env production` from this folder. Without `--env production` it deploys a preview to `strukt-site-preview` on workers.dev.

See [ADR 0001](../../docs/decisions/0001-monorepo.md) for how the site and the desktop app ship from one repo.
