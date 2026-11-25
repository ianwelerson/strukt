# 0027: Setup cards in the chats, and the tier of each setup procedure

Status: accepted on 8 November 2026 (WP4 of the November product review). Extends ADR 0026.

## Decision

1. **Every bit of setup a chat helps with has a card.** Besides `propose_server` and `ask_secret` (ADR 0026), the chats get `propose_setup` with four kinds: `link_tracker` (a connected tracker and its team, for a project), `chat_model` (this chat's model and effort), `map_tracker` (map a tracker MCP server so its issues show in Work) and `create_ticket` (Create ticket, prefilled from the conversation). Their card kind is `setup`, named by `found.setup`. Home's and the project chat's instructions say to propose these cards and never to write manual steps.
2. **Cards open the shared flows.** Add server opens `AddMcpServer`. A key card uses `SecretField`. Create ticket opens the Create ticket dialog. When the shared flow ran (you clicked Connect or Create ticket there), the card is confirmed with `done` (the server id or the ticket key and link) and records it. It never runs anything again.
3. **The chat proposes, only you confirm.** Tiers:

   | Procedure                                                                             | Tier      | Why                                                                                            |
   | ------------------------------------------------------------------------------------- | --------- | ---------------------------------------------------------------------------------------------- |
   | `mcp.add`, `mcp.confirmFromRepo`, `mcp.setSecret`, `mcp.addSecret`                    | `never`   | Secrets are typed in the shared flow or the key card, never passed through a chat tool.        |
   | `mcp.signIn`, `mcp.finishSignIn`                                                      | `never`   | A browser sign-in is yours.                                                                    |
   | `mcp.autoMap`                                                                         | `never`   | The Map a tracker card runs it after you confirm.                                              |
   | `tickets.create`                                                                      | `never`   | The Create ticket card opens the dialog, where you pick the tracker and team and review it.    |
   | `home.setModel`, `projectChat.setModel`, `home.confirm`, `projectChat.confirm`        | `never`   | The chat's own switches and cards are yours. The model card runs the switch after you confirm. |
   | `projects.update`                                                                     | `confirm` | It changes more than trackers. The Link a tracker card is the way for trackers.                |
   | `mcp.check`, `mcp.setEnabled`, `mcp.setCategory`, `mcp.propose`, `mcp.confirmMapping` | `confirm` | No secrets, and each shows a confirmation card.                                                |

| `mcp.callApi` | `never` | An API source's own tool makes its card (ADR 0028). The card runs it after you confirm. |
| `work.setPriority`, `work.setTitle`, `work.setAssignee` | `confirm` | They change a ticket in another service. A space's agent asks with an approval card instead. |

4. **A typed secret never reaches the chat.** Values go from the field to the Keychain. A failure that echoes the value is redacted before it is kept. A test reads every table, the chat's messages, what the agent was sent and the error log, and finds no secret.

## Why

- Setup steps in a chat can't be followed reliably and invite secrets into transcripts. Cards run the real flow and ask first.
- One card per setup, opening the same flow as the rest of the app, keeps one behavior everywhere.

## Consequences

- Home actions gain the kind `setup` (no migration: the column has no check).
- The chats can no longer file a ticket or map a server as a plain tool. They propose the card instead.
