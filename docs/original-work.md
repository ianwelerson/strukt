# Original work

Strukt is built from scratch and published under the MIT license. These rules keep every change safe to publish.

## Allowed

- Public documentation of public tools (Claude Agent SDK, monaco-vscode-api, VSCodium, Linear, GitHub, MCP).
- Open-source code under a compatible license, with its license kept and an entry in `THIRD_PARTY_NOTICES.md` (`pnpm notices`). The Orca plugins list what they bundle in each release's `THIRD_PARTY_NOTICES.md` (`pnpm release:orca`).
- A host app's own plugin API and typings, as its license allows (Orca's, MIT, in `plugins/orca/shared/orca-types`).
- Defaults (thresholds, timings) worked out from first principles and kept tunable.

## Not allowed

- Code, prompts, schemas, config formats, file layouts or test cases copied, translated or paraphrased from another product without a license that allows it.
- Third-party names, URLs or personal data unrelated to Strukt.
- Naming or comparing other products. The one exception is a host app Strukt runs inside, named only where Strukt runs in it: its folder `plugins/<app>/`, its user guide, the README's products table and section, its site page and its card and button on the site's home page, and the ADRs and plan sections about it (ADR 0071). Strukt Skills name Claude the same way, in `skills/`, `docs/user/skills/` and the other places ADR 0077 lists. Never compared, never in `packages/`, never in the Mac app or its Help.
- Behavior wired to one service. If something only fits one service, it belongs behind a provider.
- Secrets, tokens, `.env` files or personal data.

## Before you commit

Read your diff with these rules in mind. If you're unsure whether something crosses the line, ask in the PR.
