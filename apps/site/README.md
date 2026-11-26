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
- Docs links go to the guide on GitHub (`docs/user`).
- Fonts: Geist and Geist Mono from Google Fonts.
- `src/downloads.ts`: the Download for Mac buttons. They link `https://downloads.strukt.app/latest?mac=arm64` (or `x64`), which redirects to the newest DMG. The page swaps in the Intel link when the browser shows an Intel Mac (Chromium reports the CPU; elsewhere the graphics chip's name hints at it, and Safari falls back to Apple silicon with the Intel build one click away).

## Opening downloads

Nothing to do on the site. The buttons say **Coming soon** until the downloads Worker lists a release (`https://downloads.strukt.app/latest.json`). The build checks once, and the browser checks again on every visit, so the first release published to R2 opens them without a site deploy. A new release never needs a site change either. See `docs/releasing.md` and `infra/downloads/`.

## Deploying (Vercel)

1. Import the GitHub repo in Vercel.
2. Set **Root Directory** to `apps/site`. Vercel detects Astro and pnpm.
3. Set **Install Command** to `rm -rf node_modules ../../node_modules && pnpm install --frozen-lockfile --filter @strukt/site...`.
   - The filter installs only the site. A plain `pnpm install` installs the whole workspace, and `@strukt/native-darwin` only compiles on macOS, so it fails on Vercel's Linux builders.
   - Removing `node_modules` first matters because Vercel restores it from the previous build, which may come from a branch with different pnpm settings (such as `publicHoistPattern`). pnpm refuses to reuse it then. The package store stays cached, so the install still takes about a second.
4. Turn on **Skip deployments when there are no changes to the root directory or its dependencies**, so pushes that don't touch the site don't build.
5. Turn on **Web Analytics** in the project; the page already loads `@vercel/analytics`.
6. Optional: set `SITE_URL` (for example `https://strukt.app`) so the canonical URL is absolute.

Cloudflare Pages works too: build command `pnpm --filter @strukt/site build`, output `apps/site/dist`.

See [ADR 0001](../../docs/decisions/0001-monorepo.md) for how the site and the desktop app ship from one repo.
