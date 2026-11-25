# Clean-room rules

Strukt is a new, open-source product. Its feature ideas were informed by a product the maintainer built at their employer. These rules keep Strukt clean and safe to publish.

## Allowed

- Reading a description of what a feature does, to understand the user need.
- Re-deriving product defaults (thresholds, timings) from first principles and treating them as tunable.
- Using public documentation of public tools (Claude Agent SDK, monaco-vscode-api, VSCodium, Linear, GitHub, MCP).

## Not allowed

- Copying, translating or paraphrasing source code, prompts, schemas, config formats, file layouts or test cases from the employer's product.
- Committing any of the employer's documents. Local reference material stays in `.private/`, which git ignores.
- Employer names, internal tool names, URLs, customers or colleagues anywhere in the repo, commits, issues or PRs.
- Anything specific to one company's workflow. If a behavior only makes sense for one service, it belongs behind a provider.

## Process

- Design each subsystem from the plan and public docs, not from memory of the employer's product.
- Run the `clean-room-reviewer` subagent (Claude Code) or review the diff yourself before committing.
- Before the first public release, the maintainer confirms the employment agreement allows it (side-project and IP clauses).
