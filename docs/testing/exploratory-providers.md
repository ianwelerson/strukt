# Exploratory providers

What works, what doesn't and what it would take, for each service Strukt doesn't check on every release. One row per service. Labels on the website and in the app change only through the rule in [Services Strukt works with](../user/services.md): a contract suite, a release check and a real run.

Evidence statuses:

- **Verified real:** a run against the real service, named below.
- **Verified with mocks:** a test against a fake, named below. Says nothing about the real service.
- **Not tested:** nothing ran.
- **Needs credentials:** a real run needs an account Strukt's maintainer hasn't lent yet.

Last updated 10 November 2026. No real account of these services was used. The MCP servers' tool names and sign-ins below come from their public docs, read on that date.

## Summary

| Service                          | Label today       | Fakes                                  | Real run           | What a real run needs                                     |
| -------------------------------- | ----------------- | -------------------------------------- | ------------------ | --------------------------------------------------------- |
| Claude on Amazon Bedrock         | Works, not tested | Verified with mocks                    | Needs credentials  | An AWS account with Claude enabled in Bedrock             |
| Claude on Google Vertex          | Works, not tested | Verified with mocks                    | Needs credentials  | A GCP project with Claude enabled in Vertex AI            |
| Codex                            | Experimental      | Verified with mocks                    | Needs credentials  | The Codex CLI and an account the owner lends              |
| Other agents through ACP         | Experimental      | Verified with mocks                    | Partly (no prompt) | The owner's go for the `claude-acp` turn, then each agent |
| Sample agent (fake)              | n/a               | Verified with mocks                    | n/a                | Nothing: a fake for the Experimental framework's tests    |
| OpenAI (text generator)          | Experimental      | Verified with mocks                    | Needs credentials  | An OpenAI API key and a model to try                      |
| OpenRouter (text generator)      | Experimental      | Verified with mocks                    | Needs credentials  | An OpenRouter key and a model to try                      |
| Ollama (text generator)          | Experimental      | Verified with mocks                    | Not tested         | Ollama on the build Mac and one small model. No account   |
| LM Studio (text generator)       | Experimental      | Verified with mocks                    | Not tested         | LM Studio's server on the build Mac. No account           |
| Other chat completions endpoints | Experimental      | Verified with mocks                    | Needs credentials  | An endpoint's address, and its key when it needs one      |
| GitHub Enterprise                | Works, not tested | Verified with mocks                    | Needs credentials  | A GitHub Enterprise Server and a token on it              |
| GitLab                           | Experimental      | Verified with mocks                    | Needs credentials  | A GitLab account, a check repo and a release check        |
| Bitbucket                        | Not supported     | Verified with mocks (its MCP server)   | Needs credentials  | Same as GitLab                                            |
| Linear through MCP               | Works, not tested | Verified with mocks                    | Needs credentials  | A Linear workspace, signed in through its MCP server      |
| Jira (its own provider)          | Experimental      | Verified with mocks                    | Needs credentials  | A Jira Cloud site, an account email and an API token      |
| Jira through MCP                 | Works, not tested | Verified with mocks                    | Needs credentials  | A Jira Cloud site and an API token                        |
| Other trackers through MCP       | Works, not tested | Verified with mocks (Jira-shaped fake) | Not tested         | Any tracker's MCP server and an account                   |
| Notion through MCP               | n/a               | Verified with mocks                    | Needs credentials  | A Notion workspace, signed in through its MCP server      |
| Slack through MCP                | n/a               | Verified with mocks                    | Needs credentials  | A Slack workspace and an app with a user token            |
| Other MCP services               | n/a               | See the MCP matrix (WS3)               | Not tested         | Per server                                                |

None of these moved to Ready. The website lists only Ready services. Jira isn't shown on the website or in the services list (decision 11). The user guide names its own experimental provider only where Settings › Connections › Experimental integrations is described.

## MCP servers of services Strukt hasn't tested

When you connect the MCP server of a service Strukt recognizes but hasn't tested, the server's card and its What it gives you say so, for example "Strukt hasn’t tested Jira yet. It reads what the server offers and uses what it can." The profile is still read from the server's own tools. The service is named from the server's name, address and command (`packages/shared/src/mcpServices.ts`), and tested comes only from the services list. For Linear and GitHub, which are Ready through their own providers, the note names their MCP server.

What the public docs say, and what the fakes in `packages/provider-mcp/test/matrix/servers.ts` now match:

| Service   | Server read                                           | Sign-in                                                                       | Tool names (examples)                                                                                                         |
| --------- | ----------------------------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Jira      | `mcp-atlassian` (community, run with `uvx`)           | `JIRA_URL`, `JIRA_USERNAME` and `JIRA_API_TOKEN` (or `JIRA_PERSONAL_TOKEN`)   | `jira_search`, `jira_get_issue`, `jira_add_comment`, `jira_get_transitions`, `jira_transition_issue`, `jira_get_all_projects` |
| Jira      | Atlassian's remote server, `mcp.atlassian.com/v2/mcp` | OAuth 2.1 in the browser (an API token optionally)                            | `searchJiraIssuesUsingJql`, `getJiraIssue`, `listJiraIssueTransitions`, `transitionJiraIssue`, `addOrEditJiraIssueComment`    |
| Bitbucket | Atlassian's remote server (same address)              | OAuth, only for workspaces linked to an organization                          | `listBitbucketRepositories`, `listBitbucketRepoPullRequests`, `createBitbucketRepoPullRequest`, `listBitbucketRepoPipelines`  |
| GitLab    | GitLab's own server, `<host>/api/v4/mcp`              | OAuth with the `mcp` scope, or a fine-grained token. Legacy tokens get a 403  | `list_projects`, `get_merge_request`, `save_merge_request`, `get_repository_file`, `list_pipelines`, `list_work_items`        |
| Notion    | Notion's hosted server, `mcp.notion.com/mcp`          | OAuth in the browser (MCP tokens on Business and Enterprise)                  | `notion-search`, `notion-fetch`, `notion-create-pages`, `notion-update-page`, `notion-create-comment`                         |
| Slack     | Slack's own server, `mcp.slack.com/mcp`               | OAuth with a user token. Streamable HTTP only, no dynamic client registration | `slack_search_public`, `slack_search_channels`, `slack_read_channel`, `slack_read_thread`, `slack_send_message`               |

- **Verified with mocks:** `packages/provider-mcp/test/untested-services.test.ts` connects each one with a fake credential, checks its category (Jira a tracker, GitLab and Bitbucket code hosts, Notion docs, Slack messaging), its operations and its sign-in type, and that it is named and marked not tested. `apps/ui/test/serverOverview.test.tsx` checks the card's words. `packages/provider-mcp/test/matrix.test.ts` runs the same fakes through a chat tool and a dashboard read.
- **Found and fixed:** a Jira server added by hand, with no kind picked, stayed in Other and never brought its tickets to Work. Strukt now maps a server whose tools clearly are a tracker as it connects. GitLab opens merge requests with `save_merge_request`, which the profile didn't read as opening one. `mcp-atlassian` lists projects with `jira_get_all_projects`, which the tracker mapping now finds.
- **Not known without a real run:** Atlassian's remote server shows only its main tools and reaches the rest through `discover` and `execute…` tools, so its real list may be shorter than the fake's. Its tools need a `cloudId`, which Strukt's mapping doesn't fill yet. Slack's server needs your own Slack app (client id and secret) since it has no dynamic client registration.

## Claude on Amazon Bedrock and Google Vertex

- **How it connects:** from the engine's environment (`CLAUDE_CODE_USE_BEDROCK=1` with an AWS region and profile, or `CLAUDE_CODE_USE_VERTEX=1` with a project and region). Setup doesn't offer it (ADR 0020).
- **Verified with mocks:** `packages/provider-claude/test/claude.test.ts`, "runs on Bedrock or Vertex from your cloud account, with no API key", "names models the way each backend takes them" and "reaches Bedrock and Vertex through Strukt's own Claude Code with the cloud account". They check that sessions and small calls get the cloud account's environment and no API key, and that Bedrock names models `anthropic.claude-…` with `STRUKT_BEDROCK_MODEL_PREFIX` for inference profiles.
- **Not known without a real run:** whether the account's model access, quotas and region match what Strukt asks for, and how a throttled request reads in a chat.
- **To make it Ready:** a `claude-cloud` release check (one read-only Haiku session in a scratch space on each cloud), an account to run it with, and a decision on offering it in setup.

## Codex

- **Today:** Experimental (D25). One provider (`packages/provider-codex`) speaks `codex app-server`'s JSON-RPC on stdio, protocol v2 as `codex-cli` 0.173.0 publishes it (Apache-2.0), checked against its published JSON Schema on 2 December 2026. Its types are Strukt's own: `pnpm --filter @strukt/provider-codex codex:types` writes the CLI's generated types to `generated/`, which git ignores, and `test/protocol.test.ts` checks Strukt's method names against them when they are there. Turn it on in Settings › Connections › Experimental integrations, then **Save key…** on its card puts an OpenAI API key in the Keychain. Without a key it uses the sign-in Codex's own CLI keeps.
- **How it runs:** each session starts its own app-server under Strukt's sandbox with `~/.codex` (or `CODEX_HOME`) as protected agent state: Codex may write its sessions and logs there, never its `config.toml`, `AGENTS.md`, hooks, rules, skills or prompts. Every turn asks for `approvalPolicy: "untrusted"` and `sandboxPolicy: externalSandbox` with the network on, so Codex's own sandbox stays off under Strukt's. The key goes over `account/login/start` with Codex told to keep it in memory only (`cli_auth_credentials_store = "ephemeral"`). MCP servers and Strukt's tools go in the thread's config over stdin, skills as extra roots (`skills/extraRoots/set`). Command, file change and permission requests go to the tool permit, Codex's questions and MCP prompts to question cards. Token counts are Codex's own, and the cost is estimated from the public price list (D24.4).
- **The approval spike (D25.5), from the protocol:** with `untrusted`, a command Codex trusts as read-only (`ls`, `cat`, `rg` and the like) runs without a request, so it never reaches the permit. It still shows in the timeline and runs inside Strukt's sandbox. Codex's hooks run inside Codex and can't hand a call to Strukt, so they can't act as a pre-tool hook. Codex would call your own MCP servers with no request to Strukt, so Strukt sits in between: it connects to each server itself and serves its tools on a session endpoint under the server's name. Every call then passes the guard as `mcp__<server>__<tool>` and asks on an approval card when it should, like Claude's MCP calls. A server's program runs under the session's sandbox. Strukt's own tools reach the endpoint the same way. Verified with mocks (`packages/providers/test/mcp-proxy.test.ts` and the Codex provider tests).
- **Verified with mocks:** `packages/provider-codex/test/provider.test.ts` runs the agent contract suite against a fake app-server (`src/fake-app-server.ts`, its own process speaking the protocol), with its approval, limit, sign-in and crash cases, plus the key only over the protocol, the thread's config and instructions, Strukt's tools through the endpoint and the permit, each turn's sandbox policy, command and file approvals (allow, deny, ask), read-only sessions, questions, permission requests and MCP prompts, usage and rate limits, the account without a turn, compact, Send now, skills, a CLI that is too old and one that isn't installed. `test/replay.test.ts` runs the contract suite on a replay (`test/replays/fake-app-server-0.173.0.ndjson`, recorded from the fake with `scripts/record-replay.ts`). `test/sandbox.test.ts` runs the fake under a real `sandbox-exec`: a command writes in the space and in Codex's home, and fails on its config, `AGENTS.md`, skills and the rest of home. `test/definition.test.ts` checks that nothing builds it while its switch is off. `packages/service-checks/test/codex.test.ts` runs the `codex` check on the fake.
- **Not known without a real run:** everything the fake can't say: how the real app-server answers each call above, which commands it trusts, whether skills handed as roots load, and how a usage limit reads. The `codex` release check (`pnpm release:services --only codex`, with the CLI on the PATH and `OPENAI_API_KEY`, or `STRUKT_CHECK_CODEX_SIGNED_IN=1`) starts it, reads the account and the models with no tokens, then runs a read-only turn and one that asks before a command. The turns spend tokens, so they run only with the owner's go. `CODEX_REPLAY_REAL=1` with the same script records a real replay to add beside the fake's.

## Agents through the Agent Client Protocol

- **Today:** Experimental (ADR 0049). One generic provider (`packages/provider-acp`) on `@agentclientprotocol/sdk` 2.0.2 (Apache-2.0). You add an agent you installed in Settings › Connections › Experimental integrations › Add an ACP agent (D26.6). Grok Build, Kiro and fx (D26.7 to D26.9) and the registry agents (D27) aren't built: each needs its own account.
- **Verified with mocks:** `packages/provider-acp/test/provider.test.ts` runs the agent contract suite through the generic provider against a fake ACP agent (`src/fake-acp-agent.ts`, its own process on the SDK's agent side), plus modes, models, resume and load, the sign-in error, keys in the environment only, permissions through the requirement (one card for a command, deny never runs it), file reads and writes, edits with diffs, and Strukt's tools over MCP with the token only in the protocol. `test/script.test.ts` drives the fake agent's raw-frame mode (`FAKE_ACP_SCRIPT`), where a script sends what an agent sends, odd frames included: another protocol version, sign-in and lost-session errors, permissions with every option kind, a command's output through Strukt's terminal, unknown updates, stop reasons, rate limits, a crash and a cancel. The contract suite's approval, limit, sign-in and crash cases run on both modes. `test/sandbox.test.ts` runs a terminal command under a real `sandbox-exec`: a write in the space works, one elsewhere in home fails. `test/claude-acp.test.ts` replays Claude Code's ACP adapter. `packages/core/test/acpAgents.test.ts`, `packages/api/src/experimental.test.ts`, `apps/daemon/src/acp.test.ts` and `apps/ui/test/acpAgents.test.tsx` cover adding, checking, signing in and removing a local agent.
- **Verified real (no prompt):** on 2 December 2026, `@agentclientprotocol/claude-agent-acp` 0.108.0 opened its session in Auto, and the generic provider switched it to its asking mode (`default`) with `session/set_mode`. Its replay is `packages/provider-acp/test/replays/claude-agent-acp-0.108.0.ndjson`. Earlier, on 10 November 2026, 0.97.0 (Apache-2.0) ran through the generic provider and the `claude-acp` release check with a scratch home folder and no sign-in: initialize, a session in its asking mode (`default`), its models (`default`, `opus`, `fable`, `sonnet`, `haiku`) and closing it. No tokens were spent and nothing in your own `~/.claude` was touched.
- **Not known without a real run:** a turn, permission requests and terminal calls from a real agent. The `claude-acp` check's **One read-only turn** spends tokens on your Claude login, so it runs only with the owner's go: `pnpm release:services --only claude-acp` in a run that isn't read-only, with the adapter on the PATH or `STRUKT_CHECK_CLAUDE_ACP` pointing at it.
- **Gaps on every ACP card:** it may run commands itself (inside the sandbox) instead of through Strukt's terminal, usage is estimated unless it reports tokens, no fork of a chat, and no skills unless its profile names a skills folder.

## The Experimental framework's sample agent

- **What it is:** a scripted fake (`createSampleExperimentalAgent` in `packages/providers/src/fake-experimental.ts`) used by tests and the app's sample data. It is never registered in a real build.
- **Verified with mocks:** `packages/providers/test/experimental.test.ts` runs it through the agent contract and checks the registry rules: an experimental provider that claims tested is refused, and one that is off is never built, registered or started. `packages/core/test/experimental.test.ts` checks the switches, the confirm, Claude staying the default and the small model, and where it may run.
- **Promotion:** an experimental provider moves on only with a release check that passes against the real service (`verified_real`) and its kind's contract suite.

## Text generators

- **How it connects:** each one is an experimental integration (D24, ADR 0046). Turn it on in Settings › Connections › Experimental integrations, then choose it in Settings › AI › Small calls with its model. OpenAI and OpenRouter take a key, saved to the Keychain. Ollama and LM Studio run on this Mac with no key. An address you give takes a key when it needs one.
- **Verified with mocks:** `packages/provider-openai-compatible/test/generator.test.ts` runs `describeSmallModelContract` for each flavor against a fake chat completions server shaped like each one (OpenAI's rate-limit headers and `max_completion_tokens`, OpenRouter's maker/model ids, Ollama's error shape, LM Studio's), plus JSON answers with and without schema support. `apps/daemon/src/generators.test.ts` runs a handover through the daemon's wiring against a fake endpoint and a fake Ollama, and the fallback to Claude. `packages/service-checks/test/generators.test.ts` runs each release check against the fakes.
- **Not known without a real run:** whether each service still takes `response_format` with a JSON schema on the model you pick (Strukt asks in words and checks the answer when it doesn't), how long a local model takes to load on the first call, and OpenRouter's prices for models the public price list names only under their maker.
- **To make one Ready:** its release check (`pnpm release:services --only ollama`, `lm-studio`, `openai`, `openrouter` or `openai-compatible`) passing against the real service, and the owner's go. Ollama and LM Studio need no account, only the app and a small model on the build Mac.

## GitHub Enterprise

- **How it connects:** `STRUKT_GITHUB_API_URL` set to the server's API root. Remotes, PR links, the GitHub CLI login and its sign-in command follow that host.
- **Verified with mocks:** `packages/provider-github/test/github.test.ts` runs the whole code host contract suite against a fake server whose API root is `/api/v3` on its own host (`code.example.com`), and "claims the remotes of the GitHub Enterprise server its API root names".
- **Not known without a real run:** the server version's API differences, SSO, and self-signed certificates.
- **To make it Ready:** run the `github` release check with `STRUKT_GITHUB_API_URL` pointing at a real server.

## GitLab and Bitbucket

- **Today:** not supported as code hosts. Their MCP servers can be added like any other, and Strukt maps a server to the code host category and shows its fit (`packages/provider-mcp/src/categories.ts`). The code host category is marked `usedByStrukt: false`: no screen uses a mapped code host yet, so PRs, checks and Code Review don't work through them.
- **What it would take:** either a `CodeHostProvider` per host (merge requests and pipelines for GitLab, pull requests and pipelines for Bitbucket), passing `describeCodeHostContract`, or using a mapped code host MCP server as a provider the way mapped trackers are used. The first is the path to Ready.
- **GitLab now (2 December 2026):** `packages/provider-gitlab` is an experimental code host over REST API v4. It passes `describeCodeHostContract` against a fake GitLab API, with tests for draft titles, pipeline jobs as checks, reviewers and approvals, posting a review, errors, rate limits, redirects and pages. The endpoints come from GitLab's public API docs, read that day. No real GitLab account was used. To be Ready it needs a release check in `packages/service-checks` and a real run on a check project.
- **Evidence:** their MCP servers are verified with mocks shaped from their public docs (above). A real run needs an account (Needs credentials).

## Linear through MCP

- **How it connects:** sign in in the browser through Linear's MCP server. Strukt maps it as a tracker as it connects.
- **Verified with mocks:** `packages/provider-mcp/src/fakeLinear.ts` and its tests map it and use it for Work.
- **To make it Ready:** a release check with an MCP sign-in kept in an isolated home (decision 12), after WS1. Needs a Linear workspace.

## Jira (its own provider)

- **How it connects:** Settings › Connections › Experimental integrations. Turn Jira on, then Connect with the site, the Atlassian account email and an API token (Basic auth). All three go to the Keychain (`jira.site`, `jira.email`, `jira.apiToken`).
- **Verified with mocks:** `packages/provider-jira/test/jira.test.ts` runs the tracker contract suite against a fake Jira Cloud REST API v3, plus JQL paging by `nextPageToken`, moves through transitions (and the refusal when the workflow has no way there), ADF descriptions and comments, a 401, a 403, a 429 with `Retry-After`, and no redirect followed with the token. `adf.test.ts` covers the ADF conversion both ways.
- **Not known without a real run:** whether the JQL for open and recently finished issues matches what people expect on a real site, transitions with a required screen field, sites whose priorities are required (clearing one), and team-managed projects' issue types.
- **To make it Ready:** a release check against a Jira Cloud site with an issue set aside for it, then a real run (decision 11 keeps it off the website until then).

## Jira through MCP

- **Verified with mocks:** `packages/provider-mcp/test/jira-contract.test.ts` runs the tracker contract suite (list, read, statuses, move, comment) against a Jira-shaped MCP server once mapped. `mapping.test.ts` checks that a status move takes the transition Jira lists for it, by name or by transition id.
- **Also verified with mocks:** `untested-services.test.ts` adds an `mcp-atlassian`-shaped server by hand, as its README sets it up, and its tickets assigned to you reach Work with no kind picked and no mapping step.
- **Not known without a real run:** workflows where a status can't be reached in one transition, JQL for "assigned to me" on that site, and Atlassian's remote server (its `cloudId` argument).
- **To make it Ready:** a release check through MCP and a Jira Cloud site (decision 11). Until then it stays Works, not tested.

## Other trackers through MCP

- **Verified with mocks:** the same mapping and contract as Jira, since the mapping is by tool names and argument templates, not by service.
- **Not tested:** no second real tracker's MCP server was mapped. The heuristics name Asana, ClickUp, YouTrack, Shortcut and Trello, but none was run.
