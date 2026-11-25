# 0048: Edit and resend continues from a fork, and keeps the earlier attempt

Status: accepted on 10 November 2026 (D22.1). The number is the next free one when this lands. Renumber if another ADR took it.

## Decision

1. **Each turn keeps where the session stood after it.** The provider reports, with each turn's result, the last message of the session's main conversation (`resumeAt`, Claude Code's chain entry). Strukt keeps it with the session id and the running totals on the turn (`turns.resume_point`, migration `0033_rollback`).
2. **Editing a message goes back to just before it.** Edit and resend closes the session and starts the next one as a fork of the turn before that message (`resume`, `forkSession` and `resumeSessionAt` in the Agent SDK). Editing the first message starts a fresh session. The new text then goes as your next message. The point to continue from is kept on the chapter (`chapters.resume_at`) until the fork has started, so a restart in between still forks.
3. **The earlier attempt stays.** Nothing is deleted from the transcript. A mark (a system entry with `rollback: { from, to, turns, files }`) folds the edited message and everything after it under "Show the earlier attempt". A message inside an earlier attempt can't be edited again. An edit before an earlier attempt folds it too.
4. **Files never roll back by themselves** (owner's answer, 9 November 2026). The mark lists what those turns wrote, and **Revert these turns' changes** reverts, on request, every AI hunk of those turns that you haven't edited since (D5.5's revert, newest turn first, bottom of each file up), and says so in the conversation.
5. **Only where it is possible.** Edit shows between turns, on your own messages that started a turn (not one sent into a running turn), for providers with the `rollback` capability. A turn before the edited message with no point to continue from refuses the edit and says why.

## Why

Trying again from an earlier message is how people steer an agent that went the wrong way. Forking keeps the original session untouched, and keeping the earlier attempt readable means nothing you saw disappears.
