# 0067: Scheduled and triggered briefs

Status: accepted on 23 November 2026.

## Context

Some work repeats: a weekly dependency update, release notes after every merge, a look at each item a tracker hands you. Writing the same brief again each time is busy work, and Strukt already watches PRs, checks, review requests and trackers.

## Decision

1. **A trigger is a brief that adds itself to the queue.** It never starts a space by itself: the brief goes to the end of the queue and the engine starts it as slots and memory allow, like a brief you added.
2. **Two kinds of when.** A schedule (every so many minutes, 5 at least, or a five-field cron line in the Mac's local time) or an event Strukt already records: `pr_merged`, `pr_closed`, `pr_checks_failed`, `review_requested`, `tracker_item_assigned`, `tracker_item_came_back`. No new polling, no webhooks, nothing that needs a server.
3. **Events come from the event log.** Each event trigger keeps a cursor in the log and reads only what came after it was made (or changed). A new `work.item_assigned` event marks items that are new after a tracker's first sync.
4. **Guards against floods.** A schedule that came due while the Mac slept fires once. A schedule doesn't add another brief while its last one still waits in the queue. Several events about one subject in one look add one brief. Each trigger adds at most `work.triggersPerDay` briefs a day (10 by default).
5. **The brief says why.** An event trigger's brief gets the event in its title and a line under its instructions, so the agent knows which PR or item it is about.
6. **Settings.** `work.triggers` turns them all off; Work and queue off also stops them. They are stored in SQLite (`brief_triggers`), not in the repo's `.strukt/`, since they are about your queue, not the project.

## Why

- The queue already has requirements, slots and memory pacing. Going through it keeps every safety the queue has.
- Reading the event log reuses the polling Strukt does anyway and works offline: nothing fires that wasn't seen.
- Cron is the shortest way to say "weekdays at 9"; minutes cover the simple case without learning it.

## Not decided here

- Triggers committed to a repo's `.strukt/` for a team.
- Filters beyond the project (a label, a branch, a check name).
- Where the Work screen shows them; the API, CLI and TUI come first.
