# 0013: Ask tabs, slash commands, memory layers in the core, Linear OAuth and frame origins

Status: accepted on 5 November 2026

## Decision

1. **Ask tabs fork again for every question.** An Ask tab (`ask_tabs`, up to four per space) keeps the session of its last answer; the next question forks that session read-only, and the first forks the space's chapter. Nothing a tab does reaches the space's session. Answers are rows of `chapter_asks` with a `tab_id`, charged by increase over the session they forked.
2. **Slash commands are text before they are sent.** `/name args` becomes the repo's command (`.claude/commands`), then yours (Strukt's `commands` folder, then your agent's), then Strukt's twelve, by first match; the provider's own commands (listed when its session starts) go as written. Fast mode's wrap-up card runs the skipped steps with Strukt's commands.
3. **Take over goes through the editor's terminal.** Strukt closes its side of the session, the space's editor opens a terminal running the provider's resume command in the space's folder, and messages wait in the held messages until you hand it back.
4. **The core acts on the governor's level through a gauge.** The governor and the core are on the same layer, so the daemon plugs the governor's level into `core.memory`. The core applies layer 2 (thread limits in new sessions' environment and a note in each turn), layer 3 (the tool requirement refuses a second sub-agent when tight and any at critical), layer 6 (Strukt's own next step waits in the held messages at critical and above; your messages always go; Send now sends it) and layer 7 (Ask tabs and the review chat: a warning when tight, held for Send anyway at critical, refused at emergency).
5. **Messages between spaces are a card or a confirmed call.** A space's agent proposes with its `message_space` host tool, which makes a card in its own space; approving sends it. `spaces.message` sends at once, so from Home it goes after Home's own confirmation card.
6. **Linear OAuth uses PKCE and a loopback redirect** with your own OAuth app's client id, no client secret. Tokens are one Keychain entry (`linear.oauth`, base64url JSON, since the entry takes no quotes) and are refreshed a minute before they expire.
7. **Snippet files are app-level only.** Settings and keybindings layer app < project < space (ADR 0012), but a snippet file you make, change or delete in any space's workbench is kept for the app and passed to every open editor. Snippets add rather than override (each one is offered by its prefix), VS Code itself keeps user snippets global or per workspace folder rather than per window, and ADR 0012's merge already hands every level the app's snippets; a per-space copy would only hide a snippet from the other spaces without a way to see why. A repo's own `.vscode/*.code-snippets` still work per project.
8. **An editor frame's origin is the space id in base32**, lowercase, split into 63-character labels when longer. Hosts are case-insensitive, so lowercasing the id (and turning `_` into `-`) could give two spaces one origin and one workbench storage.

## Why

- Forking per question keeps a tab's side conversation from ever touching the work, at the price of one fork per answer, which the providers make cheap by resuming.
- Expanding commands in Strukt makes them work the same with any provider, and testable without tokens.
- The editor's terminal is already in the space's folder and outside the governor's reach (your terminal), so a session you drive by hand is never frozen or interrupted.
- A gauge keeps the layering rule: the core never imports the governor.
- Base32 is one-to-one and stays inside what a host may hold.

## Consequences

- Spaces made before 0013 start their workbench state (open tabs, layout) fresh once.
- Settings › Integrations shows Sign in with Linear: OAuth when an OAuth app's client id is set up (`STRUKT_LINEAR_CLIENT_ID`, or kept from an earlier sign-in), the API key field otherwise.
- Thread limits only reach sessions started while memory is short; running sessions get the note in their next turn.
