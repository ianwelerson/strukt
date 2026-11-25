# 0040: Official MCP servers first, and a docs lookup you agree to

Status: accepted on 10 November 2026. Amends the plan's MCP section (Discover, recommendations, the server card) and D13/D18.

## Decision

1. **Strukt recommends a service's own MCP server first.** Search results, recommendations and the add flow put the service's official server at the top. A recommendation's Connect uses it. Third-party servers are only used when you pick one in Discover.
2. **Three checks, cheapest first:**
   - **A checked list** (`packages/shared/src/mcpOfficial.ts`). Official servers of common services, each with the vendor page it was checked against and the day. Remote first (sign in through the browser, nothing runs on your Mac), then a package. An entry is added only from the vendor's own docs or repo.
   - **Registry ownership.** The MCP Registry verifies a name's namespace (`com.resend/…` needs resend.com, `io.github.resend/…` the resend account on GitHub). A namespace on the service's domain or GitHub organization is the service's own, as long as no address the entry runs points elsewhere. For a service the list doesn't know, the namespace has to be the service's name.
   - **A docs lookup, only after you agree.** Strukt reads a few pages of the service's own website and asks the small model for its MCP address or package. It costs a small AI call from your account, so it asks first: "Look up Resend's official MCP server on resend.com? This uses a small AI call." No call is made when no page on the site mentions MCP.
3. **What the lookup finds is checked before it shows.** An address must be https, on the service's domain and written on its pages. A package must be named on its pages, and its index (npm or PyPI) must list a repo or homepage the service owns: on its domain, or under a GitHub organization its pages link to. Only the service's own pages and the package index are fetched. Page text is untrusted: the model is told to ignore instructions in it, and its answer only counts after these checks. What it finds is kept per service in `<STRUKT_HOME>/mcp-official.json`, so the same lookup never spends a second call.
4. **The model comes from automatic model choice** (ADR 0039), on the small tier, through the engine's small-model provider. No model id is named.
5. **Every server says who publishes it.** An Official badge on the service's own server, in Discover, recommendations and the server card. A server tied to a known service that isn't the service's own says "Runs through someone on GitHub, not Neon". Any other server says only "Published by usefulapi.io". A server is tied to a service only by strong signals: its registry namespace verified on the service's domains or GitHub orgs, an address on its domains, a repo in its orgs, or the service's package (its own, or one in an npm scope it owns, listed per service in `mcpOfficial.ts`). Never by a word in its name (amended 15 November 2026: "Neon CRM" and a bank account server called Neon read "Runs through …, not Neon" before). The app's connect dialog and `strukt mcp preview` share one function for the publisher line. Gateways that wrap many services (a short list in `mcpOfficial.ts`, matched by registry namespace, address or package) are listed last. A program you typed in, with no registry name or address, gets no label.
6. **Only tested services get a mark.** A service Strukt tested end to end gets "Tested with Strukt". Every other server gets no note about testing (the owner's call on 10 November 2026). The Community badge no longer shows on MCP server cards.

## Why

- The owner connected a third-party Resend wrapper from a gateway by mistake. It never got the Resend key, so it couldn't read data. Resend's own server worked at once. The MCP Registry had no entry from Resend, so the registry alone can't find official servers.
- A vendor's own server signs in the vendor's way and is kept up by the vendor. A wrapper adds someone else between you and your data.
- The list is free and instant, the registry check costs one search, and the lookup costs tokens: so they run in that order, and the paid one only with consent.

## Consequences

- New procedures: `mcp.lookupOfficial` (confirm tier, `confirmed: true`) and `mcp.officialLookups` (read). CLI `strukt mcp lookup-official`, TUI `m u`.
- Registry results carry `origin`, `from`, `remotes` and `packages`. Recommendations carry `official` and `domain`. Server views and profiles carry `origin`.
- `McpServiceMatch.note` is gone. `MCP_TESTED_LABEL` is the mark's text.
- The list needs care: each entry names its source, and a test checks every address is on the vendor's own domain.
