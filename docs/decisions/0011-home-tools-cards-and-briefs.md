# 0011: Home's tools, confirmation cards, briefs and digests

Status: accepted on 5 November 2026

## Decision

1. **Home's tools are the router.** Every procedure whose meta tier is `read` or `confirm` becomes a tool (`queue.addBrief` → `queue_addBrief`); `never` procedures and procedures of a feature that is off are left out. Home's session gets only these tools: providers take them as host tools (`SessionOptions.hostTools`, capability `hostTools`), and Claude gets them as an in-process MCP server named `strukt` with every built-in tool turned off. The parity test fails when a procedure not marked `never` has no tool.
2. **A `confirm` tool only makes a card.** Calling it checks the arguments, records a Home action (`home_actions`) and answers the model that nothing ran. Your Confirm runs the procedure through the router with the same context a window uses; Decline closes it. The model hears what you decided as a short note at the top of your next message, not through an extra turn.
3. **Three tools are Home's own.** `start_work` resolves the project, looks up a ticket only when you mentioned one, finds open spaces in the same project that changed files the request names (or share words with it) and proposes stacking on the best one, then shows a Ready to create card; it creates nothing. `ask_space` asks a read-only fork of a space's open chapter. `remember` adds to Home memory, which you can edit or remove.
4. **Every message starts with a snapshot** (`<snapshot>…</snapshot>`): projects with ids, open spaces, Work per provider and the queue, reviews waiting, the Inbox, Home's own waiting cards, slots and Mac memory. Home memory goes into the session's instructions; a change to it restarts the session (resumed) on the next message.
5. **Home has its own chapters** (`home_chapters`, `home_messages`). A new one starts at the end of each day by default, carrying open to-dos and questions across spaces; Home memory is always carried.
6. **The morning brief and digests are written from the event log, without a model.** The brief comes once a day after its time (09:00 by default); a digest batches what happened since the last one into one message at most every `home.digestMinutes` and is skipped when nothing happened.

## Why

- Generating tools from the router keeps the UI, the CLI and Home able to do the same things, and the tier decides once what Home may do without asking.
- A card that only records keeps "Home starts or steers work only after asking" true whatever the model does.
- Project resolution and stacking in code give the same Ready to create card on any model, and can be tested without spending tokens.
- Briefs and digests from events cost nothing and say only what happened.

## Consequences

- A new procedure is a Home tool as soon as its tier allows it; giving it `never` is the way to keep it from Home.
- Providers without host tools can't be Home.
- Home's tables are separate from spaces' chapters and transcript, so chapter search covers spaces only.
