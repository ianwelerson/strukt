# @strukt/providers

Every outside service is a provider of a kind. This package holds the kinds' interfaces, the registry, fakes and the contract tests. It is layer 2: it imports only `@strukt/shared`.

## Kinds

| Kind            | Interface                                                                            | Built-in provider                        |
| --------------- | ------------------------------------------------------------------------------------ | ---------------------------------------- |
| `agent`         | `AgentProvider` → `AgentSession` with an `AgentEvent` feed                           | Claude (`@strukt/provider-claude`)       |
| `small_model`   | `SmallModelProvider.complete({ system, prompt, schema })`                            | Claude Haiku (`@strukt/provider-claude`) |
| `tracker`       | `TrackerProvider`: listAssigned, getItem, statuses, setStatus, comment, parseKey     | Linear (`@strukt/provider-linear`)       |
| `code_host`     | `CodeHostProvider`: parseRemote, repoInfo, prForBranch, prStatus, listReviewRequests | GitHub (`@strukt/provider-github`)       |
| `notifications` | `NotificationProvider.notify()`                                                      | macOS (later)                            |

CMSs join with their delivery.

## Registry

Providers register with a manifest: kind, id, how you connect it (`auth`, `authMethods`, the `secret` it reads), a settings schema (the settings form is rendered from it) and `tested` (the Tested badge; MCP-mapped ones are Community). Several of one kind work side by side: `all('tracker')` lists every tracker, `get('tracker')` is the default. `codeHostFor(remoteUrl)` asks each code host's `parseRemote`, so a new host needs no table elsewhere.

## Trackers and status mapping

Every tracker maps its statuses onto `backlog`, `todo`, `started`, `review`, `done` and `canceled` (`normalizeStatus` covers categories and common names; "In Review" becomes `review`). A project then picks which of its tracker's statuses mean work started, ready for review and merged.

## AI agents

- `capabilities` says what a provider can do (hooks, permission callback, fork, MCP, subagents, effort, context usage, compact, Send now). Strukt checks them before offering a feature.
- A session streams `delta` text, then a full `text`, tool calls and results, `compact`, `background` and one `result` per turn with tokens per model.
- `send({ text, now: true })` joins the running turn (Send now); without `now` it waits for the next turn.
- `startSession({ resume, fork: true, readOnly: true })` is how chapters are asked about without touching the live session.
- `costOf(usage, prices)` turns tokens into an estimate from list prices.

## Secrets

Providers get credentials from an injected `SecretSource` and never keep, write or log them. A `SecretStore` can also save and forget (connecting and disconnecting a provider); `firstOf` reads several sources in order. `memorySecrets` is for tests; `envSecrets` reads `ANTHROPIC_API_KEY` for a daemon run by hand. The app's Keychain source comes with onboarding (D17).

## Testing

- `@strukt/providers/testing`: `createFakeProvider` (scripted sessions kept in memory so resume and fork work; `[slow]`, `edit <path>` and `ask` in a message change what it does) and `createFakeSmallModel`.
- `@strukt/providers/contract`: `describeAgentProviderContract(name, setup, { quick, slow })`. Every agent provider runs it against mocked traffic. No test may reach a real AI service.
- `createFakeTracker` and `createFakeCodeHost` keep items and PRs in memory. `describeTrackerContract`, `describeCodeHostContract` and `describeSmallModelContract` are the suites every tracker, code host and small model passes against recorded fixtures or a fake server. A new provider is done when its suite passes.

## Adding a provider

One call runs the suite for its kind, against a fake server or recorded fixtures:

```ts
import { describeProviderContract } from '@strukt/providers/contract';

describeProviderContract({
  kind: 'tracker', // or 'agent', 'small_model', 'code_host'
  name: 'Jira',
  setup: async () => ({ provider: createJiraProvider({ secrets, apiUrl: fake.url }), dispose: fake.close }),
  options: {
    key: 'SUP-7',
    moveTo: '21',
    // Without credentials it must fail with UNAUTHORIZED or UNAVAILABLE, never return nothing.
    unauthenticated: () => ({ provider: createJiraProvider({ secrets: memorySecrets({}) }) }),
  },
});
```

Code hosts also pass `draftPr: { head, base }`, which checks a PR opens as a draft and reads back as one. To mark a service Tested, add a release check in `packages/service-checks` and set its entry in `packages/shared/src/services.ts` to `tested` (docs/releasing.md, "Check the tested services").
