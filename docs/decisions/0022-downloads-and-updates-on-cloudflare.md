# 0022: Downloads and updates from R2 through a Worker that counts them

Status: accepted on 7 November 2026. Replaces the update feed in ADR 0016 (point 4). Fills the website hook in ADR 0021 (point 4).

## Decision

1. **Files on R2, on Strukt's own address.** Published releases are copied to the `strukt` R2 bucket under `releases/<version>/` and served at `https://downloads.strukt.app` by the `strukt-downloads` Worker. GitHub Releases keeps every version. R2 keeps the last two per channel.
2. **Two channels.** A stable version (`1.0.0`) goes to stable and alpha. A test version (a prerelease, anything with a `-`) goes to alpha. Each channel has a manifest, `channels/<channel>.json`, newest first.
3. **Upload in the Downloads hook, manifest last.** The "Upload to the downloads site" step of `downloads.yml` runs `infra/downloads/scripts/upload.ts` with the checked files and `CHANNEL`. It uploads the DMGs and ZIPs, then writes the manifests, then removes versions no channel keeps. The Worker only offers what a manifest lists, so it never points at a file that isn't there. Running it again for the same release changes nothing.
4. **Updates from the channel's feed.** A signed build reads `/updates/<channel>/darwin-<arch>/releases.json`, Squirrel.Mac's JSON format, built by the Worker from the manifest. The channel follows the version (prerelease: alpha, release: stable), and `STRUKT_UPDATE_CHANNEL` can choose. The app reads the feed itself first and hands it to Squirrel.Mac only when it offers a newer version, so it never moves back. The version saved for What's new comes from the feed or a version in the release name, never the title. Off in unsigned builds as before.
5. **Counts in D1, nothing personal.** Each served DMG (new download) or ZIP (update) adds one to a daily total per version, Mac type, kind, country and referring host in the `strukt-downloads` D1 database. No IP address, user agent or per-download row. HEAD requests, cache revalidations and later byte ranges of one download don't count.
6. **`/latest` for the website.** `/latest?mac=arm64|x64[&channel=]` redirects to the newest DMG, stable first, else alpha. `/latest.json` lists each channel's newest version for the site, which opens its download buttons once one exists.
7. **A private stats page.** `/stats` (and `/stats.json`) shows totals, versions, Mac types, countries, days, referring sites and updates against new downloads. It sits behind Cloudflare Access for the owner. The Worker checks the Access token's signature, issuer, audience and expiry too, and has no workers.dev or preview address, so the page stays closed if Access is ever off.

## Why

- Downloads and updates keep working whether or not the repo is public.
- The old feed served only non-prerelease releases, so test versions never found an update. Channels fix that.
- Download counts without anything in the app, and without keeping data about people.
- R2 has no bandwidth fees. R2, Workers, D1 and Access for one person fit the free plans for this volume.

## Consequences

- The R2 secrets go in the `downloads` environment. Without them a release stays on GitHub only, and the step says so.
- The Worker's code and schema live in `infra/downloads/` and deploy with wrangler, separately from app releases.
- A stable user never sees prereleases. An alpha user moves to a release once it is the newest version.

## Amendment, 7 November 2026: not public yet

Downloads stay private until the owner opens them. `/latest`, `/latest.json` and `/releases/*` are behind Cloudflare Access for the owner's email, the same app as the stats, and the Worker checks the sign-in too. The updater's feed and its ZIPs move to an open path, `/updates/files/<version>/<zip>`, which serves update ZIPs only, so installed test builds keep updating. The website's buttons stay on Coming soon behind a switch (`DOWNLOADS_OPEN`), and the page doesn't ask the Worker while it is off. Someone who knows the pattern could still fetch an update ZIP, which is accepted while the repo and its releases are private.
