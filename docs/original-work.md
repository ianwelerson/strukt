# Original work

Strukt is built from scratch and published under the MIT license. These rules keep every change safe to publish.

## Allowed

- Public documentation of public tools (Claude Agent SDK, monaco-vscode-api, VSCodium, Linear, GitHub, MCP).
- Open-source code under a compatible license, with its license kept and an entry in `THIRD_PARTY_NOTICES.md` (`pnpm notices`).
- Defaults (thresholds, timings) worked out from first principles and kept tunable.

## Not allowed

- Code, prompts, schemas, config formats, file layouts or test cases copied, translated or paraphrased from another product without a license that allows it.
- Third-party names, URLs or personal data unrelated to Strukt.
- Behavior wired to one service. If something only fits one service, it belongs behind a provider.
- Secrets, tokens, `.env` files or personal data.

## Before you commit

Read your diff with these rules in mind. If you're unsure whether something crosses the line, ask in the PR.
