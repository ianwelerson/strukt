# 0078: Today, your day as a plan

Status: proposed on 29 November 2026.

## Decision

1. **One day model in the core.** `packages/core/src/today/` joins the calendar, the trackers, the code host, the Inbox and the event log into one day: a brief, the items that need you, free blocks, a plan, meeting links and a standup. Home in the Mac app and the Orca worker both read it.
2. **No model by default.** The brief, the plan, meeting links, action items and the standup are written from data. `today.ai` (off by default) adds a polish pass on the standup, action items from notes and reply drafts, through automatic model choice. A polish pass may not add facts: every ticket key and pull request number in its answer must be in its input, or the plain draft is kept.
3. **Calendars behind a provider.** `CalendarProvider` in `packages/providers`. The first provider reads a calendar address (ICS) and works everywhere with no native code. The Mac app adds the calendars on the Mac (EventKit) after one permission prompt. A calendar address is a secret (Keychain, or Orca's encrypted plugin secrets), never a setting, and adding one allows only its host in the outbound guard.
4. **Our own ICS reader.** A bounded parser in `packages/provider-calendar` (no new dependency): 5 MB, 15 s, two redirects to the same host, at most 1,000 occurrences in the asked range, and no regular expression that can backtrack on input.
5. **The plan starts only what you approved, through the queue.** Approving a plan sets a `not_before` time on queue items. At that time the queue runs its usual checks (slots, memory, requirements, a paused queue). A start the governor holds back waits and the plan says why. Nothing is ever forced, and an approved start never moves by itself. A calendar change marks the plan stale.
6. **Nothing sends by itself.** A ticket from meeting notes is created only on Confirm, a reply leaves only on Send, and the standup is only copied. Offline, they wait in the Outbox.
7. **Data stays on the Mac.** Calendar events, meeting notes and messages live in `STRUKT_HOME` or the plugin's storage, never in `.strukt/`. The event log carries ids and counts, never titles, attendee addresses or message text.
8. **Plain notifications in Orca.** Orca's `notifications.show` has no action buttons, so its meeting alert says what is starting and Join lives in the Meeting tab, opened from a click. The Mac app's alert has Join and Prep.
9. **Names.** The end-of-day step is called End the day, because Wrap up is a workflow phase. Today is the first board tab in Orca, and Now stays the default tab.
10. **Off by default in alpha** (`features.today`, Orca's `featureToday`). Off means hidden and idle: no sync and no timers.

## Why

- Strukt already writes a morning brief, keeps an Inbox, holds outgoing actions in the Outbox, adds briefs on a schedule and paces starts by memory. Today joins these with your calendar so the day can be planned around meetings.
- Starting agents through the queue keeps one path for every start, so memory and slots still decide.
- Outside text (event descriptions, notes, messages, check logs) reaches places an agent can act. Passing it as quoted data and confirming every action keeps it from acting by itself.

## Consequences

- Delivery D36 in the build plan, with a Today subsystem, new settings and screens.
- `queue_items` gets a nullable `not_before` column, and `pickNext` skips an item before its time without holding the line.
- New tables for calendar sources and events, item state, day plans, meeting links and notes, and standups.
- The threat model gets three boundaries: calendar sources, messages and meeting notes.
- The Orca plugin's release with Today is strukt 0.2.0.
