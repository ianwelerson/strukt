# 0009: Travel mode, the Outbox and usage limits

Status: accepted on 5 November 2026

## Decision

1. **Offline is detected and always handled; low-bandwidth is a Travel mode switch.** The daemon probes the connection (`CHECK_EVERY_MS`, 30 s by default) with an HTTPS GET whose answer it knows, so a Wi-Fi sign-in page reads as offline. One failure flips to offline at once, since being wrongly offline only delays things; `ONLINE_AFTER` (2) passes in a row flip it back, so an unstable link doesn't toggle the state every period. Offline handling runs whether or not the Travel mode feature is on, because it keeps your actions from failing; the low-bandwidth switch, its suggestion and Get ready to travel need the feature. The check runs only in the daemon process, never in tests (`STRUKT_CONNECTIVITY=off` turns it off, `offline` simulates a plane).
2. **Offline, nothing waits on a dead connection.** Provider HTTP calls fail at once with an offline error. Housekeeping jobs marked `network` are skipped and run together when the connection is back (the catch-up refresh). The CI wait and the AI review requirement stay open (never waived) and say why they wait.
3. **Turns are held, not failed.** Offline or on a usage limit, messages to a space's agent wait in `held_messages` (kept across restarts) and go by themselves, in order, as one turn once nothing holds them. A turn the connection dropped, or a usage limit stopped, adds Strukt's own "carry on" message once.
4. **External actions wait in the Outbox and go only on your Send.** Pushes, draft PRs, PR updates, update branch, retarget, mark ready, re-requests, wrap-up notes and status moves asked for while offline become Outbox items. Strukt never sends them by itself, even back online. Send and Discard are tier `never`, so Home can't do them.
5. **Nothing is sent twice.** The same action asked for again (same key, like `open_pr:<space>`) is one item with the newest details. Send claims the item (`waiting` → `sending`) in one statement, so a second Send finds it taken. An item Strukt was sending when it stopped becomes `unsure` and needs Send again. Senders also check the host's state first where they can (an existing PR for the branch, a posted wrap-up, a status already moved).
6. **Low-bandwidth mode:** one slot, the rules given to agents on their next turn, web and browser tools refused by the guard, no CI waits, trackers paused, PRs read every 15 minutes. Only you switch it (`travel.setLowBandwidth`, tier `never`; the generic `settings.set` refuses the key).
7. **Usage limits wait for the reset by default.** A plan with limits gets a card per waiting space, Wait until it resets or Carry on now. Providers billed per use (Claude with an API key, Bedrock or Vertex) report `plan().limited === false`: a rate limit there is retried after 1, 2, 5, then 10 minutes, without asking. Stay awake while a usage limit resets holds the power assertion while work waits for a reset.

## Why

- A plane or a hotel portal should cost you nothing: local work goes on, and nothing you asked for is lost or sent behind your back.
- Holding a turn is cheaper and clearer than letting the agent fail repeatedly against a dead connection.
- The claim-then-send step and the `unsure` state make "sent once" checkable after a crash, which retries alone can't.

## Consequences

- One migration (`0013_travel`) adds `held_messages`, `outbox` and `usage_limits`.
- Code Review (D11) registers an Outbox sender for `post_review`; the kind is reserved.
- The app window may change `travel.suggest`, `memory.keepAwake` and `memory.keepAwakeThroughLimit` (`travel.setSetting`) besides the Pull requests settings of ADR 0007.
- Privacy: by default the daemon fetches Apple's public sign-in-detection page (the one macOS itself uses) every 30 s. It sends nothing about you and isn't telemetry, but it is a regular request to a third party; `STRUKT_CONNECTIVITY_URL` points it elsewhere and `STRUKT_CONNECTIVITY=off` stops it. A setting for both comes with Settings in D17.
- The defaults (30 s probe, 15 minute PR reads in low-bandwidth, 1/2/5/10 minute rate-limit retries) are named constants, picked so a laptop on a slow link spends little on polling while a return is still noticed within a minute.
