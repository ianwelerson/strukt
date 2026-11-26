# Agent guide for apps/site

strukt.app: a home page, a page per product (`/orca/`, `/app/`) and the user guide. When you change it:

- Static output only; no server code. It's built with Astro.
- Import brand assets from `@strukt/brand`; never copy them in.
- The site must not import anything from `apps/desktop`.
- The deploy builds only when `apps/site` or its packages change (`npx turbo-ignore`).
- Copy follows the same voice rules as the app: plain, specific, active voice.
