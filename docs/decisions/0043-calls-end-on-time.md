# 0043: Calls end on time, across sleep and dropped connections

Status: accepted on 10 November 2026. Amends ADR 0009 (Travel mode), ADR 0033 (local diagnostics) and the chats of ADR 0016.

## Context

The owner's diagnostics (iteration 2) showed MCP calls, token refreshes and housekeeping jobs held for 3 to 4 minutes across a sleep or a network drop, then failing together, six at once. Node's timers don't count time asleep on macOS, so a call's own timeout never fired, and most calls had none. The dashboard builder's Stop waited 6.9 s for a sample in flight, and after the connection dropped and came back the chat never progressed: Stop did nothing and "The chat is still answering" stayed. Durations in the diagnostics included the sleep, so a 4-minute call read as a slow server.

## Decision

1. **Every call that leaves the Mac has a timeout and a signal.** MCP tool calls and resource reads wait 60 s by default and a caller may ask for less (dashboards ask 30 s). The signal reaches the MCP SDK and API sources, so the request itself is cancelled. Token refreshes wait 30 s per server. Provider requests keep their 20 s.
2. **One interrupts hub in the engine** (`createInterrupts`, `@strukt/shared`). It aborts every call holding its signal when the Mac sleeps or the connection drops, and says when it is back online. The engine hears about sleep from the app's power events (`presence.power`, Electron's `suspend` and `resume`) and, with no window open, from a jump of the wall clock between ticks (over 20 s past a 5 s tick). After a sleep it checks the connection before saying it is back. Going offline and online again come from the connection check.
3. **An interrupted call is not a failure.** It ends as `interrupted` in Activity, logs no warning and never marks the server as failing. An MCP host call tries once more when the Mac is back online within 60 s. A dashboard source stays due and runs on the next tick, with no backoff. Remote MCP connections are dropped on an interruption and open anew.
4. **A chat turn's signal reaches its tools' calls.** `withCallSignal` hands the turn's signal down through the router, so an MCP sample a tool started stops with the turn.
5. **Stop never waits long, and always clears the turn.** In Home, project chats and the dashboard builder, Stop cuts the calls the turn's tools are making, asks the agent to stop and waits at most 1.5 s. Past that the turn ends anyway and the session is closed; the next message resumes it. A turn ends with an error you can retry from (`code: connection`) when no word comes for 10 minutes, or the connection dropped and didn't pick up: 60 s after it is back, 2 minutes while it stays down. Space chats keep their Stop: the agent confirms, or its session ends after 10 s.
6. **Diagnostics leave sleep out.** Samples mark each sleep (`sleeps`) and count procedures, jobs and calls that spanned one (`spannedSleep`) instead of timing them. The summary says how often the Mac slept.

## Why

- A sleep or a drop is the network's state, not a server's. Treating it as a failure filled the warning log, backed sources off and marked servers broken that were fine.
- Stopping calls at the sleep, and once more after the wake, is what a person would do by hand. One retry, only once back online, never turns a real outage into a loop.
- Stop is yours: it must answer at once even when the agent can't.

## Consequences

- A long tool call that really needs more than 60 s must ask for its own timeout.
- Closing a session on a late Stop costs a few seconds on the next message (the session resumes).
