# 0038: Pace work by memory can be turned off, and priority spaces

Status: accepted on 9 November 2026. Amends ADR 0002 (manual starts) and ADR 0005 (the governor).

## Decision

1. **One switch, Pace work by memory** (`memory.pacing`, Settings › Memory › Pacing), on by default. App-level only. Hint: "Strukt holds, pauses and stops work when memory runs low. Off, it only watches, and work slots set the pace." Turning it off asks first ("Stop pacing work by memory?") and says what changes. Turning it on applies with no question. `governor.setPacing` sets it from the CLI (`strukt governor set-pacing --on` or `--no-on`), the TUI (Activity, `p`) and the low memory note.
2. **Off, the governor watches and records but acts on nothing.** It still samples memory and every space's processes, records levels, the memory timeline, Activity and diagnostics, and emits `governor.level_changed`. It does not admit queued work by memory, freeze or kill groups, stop turns at critical, put editors to sleep for pressure or make room for a space you start. The rest of Strukt acts on the governor's control level, which reads OK while pacing is off. So tool thread limits, sub-agent limits, Strukt's own steps waiting for memory, chat holds, dashboard refreshes, pre-reviews and diagnostics sampling all stand down too.
3. **Off, work slots alone set the pace.** A slot is used by a space setting up or with a turn running, and by queued work once it starts, as before. Your own space still opens at once (setup, editor and terminals), but its agent's turn waits for a free slot: the message is held like any other held turn, the AI panel says "Waiting for a work slot, 2nd in line", and it goes by itself when one frees. Send now sends it anyway, past the slots. With 5 slots and 6 spaces started, the 6th waits. With 6 queue items, 5 start at once (no cooldown, no one-setup-at-a-time, no memory check) and the 6th waits. Per-project caps and low-bandwidth mode (one at a time) still apply.
4. **The line.** Spaces waiting for a slot go before the queue: priority spaces first, then by how long each has waited. The queue's next item waits behind them ("A priority space is waiting for a slot"). A turn let through counts as using its slot for up to 15 s until its space shows as working, so two turns can't take the same slot.
5. **Kept with pacing off.** Hung tool runs (no CPU for 10 minutes) and strays of archived spaces are still stopped: neither is about memory. Keep awake is unchanged. Editors keep the warm pool by count (`memory.warmEditors`): that is a count you set, not pressure.
6. **Low memory while off.** At critical or emergency the window shows a note above every view: "Memory is low. Strukt isn't pacing work, so things may slow down." Its one action is **Turn pacing back on**. It acts on nothing by itself. The status bar says "Work slots 3/5 · pacing off".
7. **Switching.** Off resumes everything frozen at once, wakes editors and drops the hold that a space you started had put on queued starts. Back on kills nothing on the spot: a fresh freeze controller times freezes and kills from that moment (a kill still needs 20 s of emergency), and the next turn stop waits a full interval (20 s). Both switches are recorded (`governor.pacing`).
8. **Priority spaces** (`spaces.priority`, `spaces.setPriority`). Set from the space's menu (**Mark as priority**, **Remove priority**), the header's Priority flag, the CLI (`strukt spaces set-priority`) and the TUI (Spaces, `f`). Persisted per space. A small flag shows in the sidebar row and the header, and Activity's live flow and slot popover say "priority". In both modes held work is released priority spaces first, and with pacing off a priority space takes a free slot before other spaces and the queue. With pacing on, a priority space is the last to be paused (its groups are frozen only when no other group is big enough), its turn is stopped only when every running turn is a priority one, and its editor stays warm before more recent ones while memory is tight. At critical it is still handled when it is the only option.

## Why

- Some people know their Mac and their work better than any threshold, and would rather run more at once and accept the slowdown. The governor's numbers are still worth watching, so watching stays.
- Slots are a count the user sets. Using them as the only requirement keeps one simple rule and hands the pace to the user.
- Holding a turn reuses the held messages that offline, usage limits and budgets already use: kept across restarts, shown in the panel, released by the engine every few seconds, with Send now as the way past.
- A priority flag answers "this one first" without a second queue.

## Consequences

- ADR 0002's "starting a space by hand never waits" holds with pacing on. With pacing off, the space opens at once and only its agent waits for a slot.
- A CLI flag for a yes-or-no field now also takes `--no-<name>`, so false can be sent (it couldn't before).
- The spaces table gains `priority` (migration `0031_space_priority`).
- The plan needs republishing.
