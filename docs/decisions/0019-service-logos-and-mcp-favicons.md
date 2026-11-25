# 0019: Service logos, and MCP servers' favicons from their websites

Status: accepted on 6 November 2026.

## Decision

1. **One `ServiceLogo` in the UI kit draws every service's mark**: agents (Claude), built-in providers (Linear, GitHub), MCP servers, and their sources on dashboards and Activity's live flow. It shows, in order: the brand's logo when the service is known, the MCP server's favicon when the engine found one, or the service's initials. Each sits on a small `--raised-2` tile.
2. **Known logos come from simple-icons** (CC0), imported icon by icon so the bundle carries only those listed in `serviceIcons.ts`. A service is matched by whole words of its provider id, name, command or URL (`npx -y resend-mcp` is Resend, `https://mcp.sentry.dev/mcp` is Sentry); a package runner (Docker, npm, Node) counts only when nothing more specific does. A brand mark is drawn in its brand color where that color has at least 3:1 contrast with the tile (WCAG's minimum for graphics), and in the theme's foreground otherwise, per theme (dark and light).
3. **The daemon, not the window, finds an MCP server's favicon** (`mcp.icon`, `createFaviconResolver` in `@strukt/provider-mcp`). The website is the remote server's host (then its parent domain: `mcp.acme.dev`, then `acme.dev`), the host of an `https` URL in a bridge's arguments (`mcp-remote https://…`), or the homepage an `npx` package lists on the npm registry (`/latest`) or a `uvx` package on PyPI. Code hosts and package indexes don't count as a homepage. It reads the home page for `apple-touch-icon` and `icon` links, then tries `/favicon.ico`.
4. **What leaves the Mac is the website's address.** Requests carry only an `Accept` header: no server id, secret, cookie or referrer. Only `https` to public host names is asked, redirects included (at most three); local names and IP addresses are never asked.
5. **Only small, plain images are kept.** Pages and package records are read up to 512 KB, icons up to 256 KB. The bytes must be PNG, ICO, GIF, JPEG, WebP or SVG by their own signature, and called an image (or `application/octet-stream`) by the server. SVGs with scripts, event handlers, embedded HTML, entities or outside references are dropped. The window shows the icon as a `data:` URL in an `<img>`, never as markup.
6. **Cached on disk, rarely refreshed, never fetched offline or in low-bandwidth mode.** Each server's icon (or that it has none) is a small JSON file in `<STRUKT_HOME>/icons/`, named by a hash of its command or URL. A found icon is fetched again after a week, a miss after a day; a failed refresh keeps the old icon. Offline or in low-bandwidth mode the cached icon is used, even when stale, and nothing is fetched or written.

## Why

- A colored square with a letter reads as the same thing everywhere. A service's own logo is what people recognise in a list of integrations.
- A bundled set covers the common services without any network call; the favicon covers the long tail of MCP servers that no list can.
- The daemon already makes Strukt's network calls and knows when it is offline or in low-bandwidth mode. Fetching there keeps arbitrary origins out of the renderer, whose content policy allows only its own and `data:` images.

## Limits

- Some brands aren't in simple-icons (OpenAI, Slack, Twilio and Playwright among them). Those show their favicon when they are MCP servers with a website, else initials.
- A host name can still resolve to a private address; the resolver doesn't resolve names itself. Only `https` is used and nothing is sent but the request for the page or icon.
- The cache is not in the database: icons are a convenience, and losing them only means asking again.
- Brand logos are their owners' trademarks; they identify the service the user connected and nothing more.

## Amended 13 November 2026: services not connected yet

Discover results and recommendations show an icon too (`mcp.siteIcon`). The window passes a site: the service's website, else its remote server's address, else `npm:<package>` or `pypi:<package>` from how it runs. Code hosts and package indexes don't count. The daemon turns it into the same lookup as a connected server's, with the same rules, the same cache and nothing fetched offline or in low-bandwidth mode. Only that address leaves the Mac. Without an icon the initials show.
