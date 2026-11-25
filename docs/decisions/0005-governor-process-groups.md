# 0005: What the memory governor may touch, and when

Status: accepted on 5 November 2026

## Decision

1. **A space's processes are found by its marker.** Every agent starts with `STRUKT_SPACE_ID`, and everything it runs inherits it. The governor reads only `STRUKT_*` variables from other processes (filtered in the native addon). Only space ids from this daemon's own database count, so a second Strukt on the same Mac is never touched.
2. **Only commands the agent runs through its shell can be frozen or stopped.** A direct child of the agent that is a shell (Claude Code's Bash tool) is a tool group, or a server when it serves or watches. Anything else the agent starts directly (MCP servers, search helpers) is a protected helper. The agent itself, the editor server (`STRUKT_PROCESS=reh`), terminals and Run panel (`terminal`, `run`) and Strukt itself are never signalled.
3. **Freezing starts at critical.** While memory is critical or worse, Strukt pauses the heaviest unprotected group of 200 MB or more, one every 4 s. Paused groups are stopped only once an emergency has lasted 25 s, and all of them resume after 12 s of OK.
4. **Every working space uses a slot**, including spaces you started yourself. Your own starts are never held back (ADR 0002), so slots can read "5 of 4"; queued work then waits.
5. **Before any signal the process is checked again**: same pid and start time, still carrying the space's marker, no protected marker.
6. **Strays** (a space's processes whose agent is gone) are stopped only once you archive that space.

## Why

- Signalling by process group or by name could hit your own work. The marker plus a fresh check before each signal keeps the governor to what Strukt started.
- The plan left the freeze level open; waiting for emergency leaves no time to recover before the kill.

## Consequences

- MCP servers Strukt configures later carry `STRUKT_PROCESS=mcp`.
- The simulator (`Simulation` in `@strukt/governor`) runs the daemon's engine steps against a modelled Mac and checks the incident timeline.

## Amendment (8 November 2026)

At critical with more than one turn running, the governor stops the newest turn **of the spaces using the most memory** (within 10% of the heaviest), not the newest turn overall. An interference test showed a quiet space losing its turn to another space's runaway test run while the runaway's own turn went on. Freezing was already fair: it always picks the heaviest group.

## Amendment (9 November 2026)

Every agent now starts in a process group of its own, through a small shell that hands a pipe (fd 4) to a watcher and then becomes the agent. Only the daemon holds the pipe's other end. When the daemon goes, however it goes, the watcher stops the group: SIGTERM, then SIGKILL after 2 s. When the agent exits, the daemon stops the rest of its group. So MCP servers and other helpers an agent starts no longer outlive it or a crashed daemon. The watcher carries `STRUKT_PROCESS=strukt`, so the governor never touches it. Commands that put themselves in another group are still found by the space's marker as strays.

## Amendment (9 November 2026): pacing off and priority spaces

[ADR 0038](0038-pace-work-by-memory-and-priority-spaces.md) adds **Pace work by memory** (on by default). Off, the governor still samples, records and reports levels, but freezes, kills, stops and sleeps nothing, and admission is by work slots only. Point 4 above changes with it: with pacing off a space you start still opens at once, but its agent's turn waits for a free slot instead of reading "5 of 4". Points 1, 2, 5 and 6 are unchanged, and hung and stray processes are still stopped. With pacing on, a **priority** space's groups are frozen last, only when no other group is big enough, and its turn is stopped only when every running turn is a priority one.

## Amendment (10 November 2026): one level, with hysteresis

An 8-hour soak with free memory hovering at the tight line (30%) logged 10 level changes in 30 minutes, and editors slept and woke with them. The level was read fresh from each reading, and the admission check, the freeze controller and the manual start note each worked the level out again on their own. The editor events also didn't carry the level or free memory they acted on, so a reader paired them with the next sample's level and saw "Memory is tight" while the level read OK.

Now the governor keeps **one level**, and editor sleep, admission, freezing, the manual start note and every reason text use it:

- A worse level is entered the moment its line is crossed. Critical and emergency are never delayed.
- A milder level is entered only once memory is **3 points past the line** (tight is left at 33% free, critical at 18%, emergency at 11%, and the swap line 3 points lower). Kernel pressure counts at once and eases with the reading.
- Tight is left only after it has lasted **30 seconds**. Critical and emergency end as soon as memory is past the margin, because they pause and stop work.
- Resuming frozen groups keeps its own 10 seconds of an OK reading, so the margin to leave tight never keeps a group stopped.
- The thresholds you set (45, 30, 15 and 8% by default) are unchanged.
- `governor.editors` events carry the `level` and `free` they acted on.

With pacing off the level is still kept and recorded the same way, and nothing acts on it.

## Amendment (10 November 2026, iteration 2): a wider margin for tight, and editors keep their state a while

The owner's diagnostics still showed the level flipping between OK and tight every 1 to 3 minutes with free memory swinging between 30% and 33-34%, and editors slept and woke each time, once awake only 8 to 10 s (loading the editors took memory and tipped it back).

- Tight is left only **5 points** past its line (35% free by default). Critical and emergency keep their 3 points.
- Tight lasts at least **2 minutes** before it eases to OK.
- Editors that woke stay awake at least **5 minutes** unless memory turns critical, which still puts them to sleep at once. Editors put to sleep stay asleep at least **3 minutes** before memory alone wakes them. A space you open always loads its own editor.

A simulator test replays the observed swings for 40 minutes: 22 sleep and wake changes before, at most one per several minutes now.
