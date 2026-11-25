# @strukt/provider-claude

Claude as Strukt's first AI agent provider (through `@anthropic-ai/claude-agent-sdk`) and as the small model for handovers and summaries (Claude Haiku 5.5 through `@anthropic-ai/sdk`). Layer 4.

## Agent

`createClaudeProvider({ secrets, auth?, query?, baseEnv?, executable? })` returns an `AgentProvider`.

- Each session runs `query({ prompt, options })` in streaming input mode and keeps the `Query` for `interrupt()`, `setModel()`, `applyFlagSettings({ effortLevel })`, `getContextUsage()` and `close()`.
- Options: `cwd`, `model`, `effort` (Opus 5.5 at `high`, since its own default is `medium`), `includePartialMessages`, `settingSources: ['project']`, the `claude_code` system prompt preset with Strukt's additions appended, `resume`, `forkSession`.
- Read-only sessions (asking an old chapter) run in plan mode with `Write`, `Edit`, `MultiEdit`, `NotebookEdit` and `Bash` disallowed.
- Send now pushes the message with `priority: 'now'`. Compact sends `/compact`.
- Edits are accepted; commands wait for the policy guard's approvals, which arrive with D7 (hooks and `canUseTool`).
- `mapSdkMessage` turns SDK messages into `AgentEvent`s. Subagent traffic is left out of the timeline. Usage comes from `modelUsage`.

## Auth

- `{ kind: 'api_key' }` (default): the key is read from the injected `SecretSource` when a session starts and passed only in the agent process's environment. It is never written to files, logs or events. Inherited `ANTHROPIC_API_KEY` and cloud switches are dropped.
- `{ kind: 'bedrock', region, profile?, modelPrefix? }` and `{ kind: 'vertex', projectId, region }` use your cloud account's credentials instead. `backendModelId` names models for Bedrock (`anthropic.claude-opus-5-5`, or `modelPrefix` for an inference profile). Vertex takes the first-party ids. `firstPartyModelId` maps reported ids back. Small calls on either run the bundled Claude Code.
- `{ kind: 'claude_cli', executable }`: your Claude CLI login (ADR 0020). With a Connect Claude token (`claude.oauthToken`) sessions and small calls run the SDK's bundled Claude Code (`bundledClaude()`) with `CLAUDE_CODE_OAUTH_TOKEN`, so your CLI's version never matters. Without one they run your `claude`, after `checkClaudeCli` finds its version is the SDK's `claudeCodeVersion` or later within the same major version. `claudeCodeFor()` makes that choice.
- `cliComplete` reads the last JSON line the CLI prints and names a flag an old CLI doesn't take.

## Models and prices

`CLAUDE_MODELS`: `claude-opus-5-5` (default), `claude-sonnet-5-5`, `claude-haiku-5-5`, 1M tokens of context each. `CLAUDE_PRICES` in dollars per million tokens: Opus $4 in, $20 out, $0.20 cache reads; Sonnet $2, $10, $0.20; Haiku $0.10, $0.50. Cache writes are priced at 1.25 times input and Haiku cache reads at a tenth of input; tune them in `src/models.ts`.

`provider.models()` hides the ones an API key can't use: it reads Anthropic's model list for the key (no tokens spent, kept an hour per key, `listModels` in tests) and keeps those through `usableModels`. An unreadable list, or another way of reaching Claude, offers all three.

## Tests

`test/fake-sdk.ts` stands in for the SDK's `query` with the CLI's message shapes. The provider passes the shared contract (`@strukt/providers/contract`) against it. No test starts Claude Code or spends tokens.
