# 0031: The website on Cloudflare, with Cloudflare Web Analytics

Status: accepted on 9 November 2026.

## Decision

1. **Hosted by a Worker with static assets.** The site (`apps/site`, static Astro) is served by the `strukt-site` Worker on `strukt.app` and `www.strukt.app`, which redirects to `strukt.app`. A preview, `strukt-site-preview`, runs on workers.dev. Cloudflare has folded Pages into Workers, so this is the current form of Pages hosting. It fits the free plan.
2. **Deploys from main.** Cloudflare Workers Builds, connected to the repo, builds and deploys on every push to main that touches the site, its brand and shared packages, or the lockfile. No deploy secret lives in GitHub.
3. **Cloudflare Web Analytics.** Page views, no cookies, nothing personal kept. It is turned on for `strukt.app` in the Cloudflare dashboard, which adds the beacon at the edge. `PUBLIC_CF_ANALYTICS_TOKEN` adds it in the page only for another host. Vercel Analytics is removed.
4. **Downloads seen twice.** The download buttons open `/download/arm64/` or `/download/x64/` on the site, a page that sends you on to the downloads Worker. The site's analytics count those pages as a second look. The Worker's counts in D1 (ADR 0022) stay the real numbers.
5. **Strukt's logo on sign-in screens.** The OAuth client metadata (`/oauth/mcp-client.json` and dynamic registration) names `logo_uri: https://strukt.app/oauth/logo.png`, so a server that shows client logos, Linear's MCP sign-in among them, shows Strukt's.

## Why

- DNS, downloads, updates and Access already run on Cloudflare. One account for all of it.
- Free hosting and analytics with no event caps that matter at this size, and no cookie banner.

## Consequences

- The Vercel project can be removed once `strukt.app` is served by Cloudflare.
- A server that registered Strukt before the logo was added keeps its old registration until Strukt signs in again with a new one.
