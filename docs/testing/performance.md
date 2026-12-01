# Performance budgets and the soak

Strukt has to stay fast and small while it runs all day. Two harnesses check that against the packaged app (D19.3): the **budget tests**, which time what you do most, and the **soak**, which runs four busy spaces for hours and looks for anything that keeps growing. Both run the app's own engine with the scripted fake agent (`STRUKT_FAKE_AGENT=1`), so they never spend AI tokens.

**Before tagging 1.0, run the full 8-hour soak on an Apple silicon Mac and keep its summary with the release notes.** A run that flags a leak, or where the app stops answering, blocks the release.

## What both use

`apps/desktop/perf/` holds the shared parts:

- `fixture.ts`: a temp `STRUKT_HOME` (short, for the socket path) with real git repos, two projects whose run command prints a line every second, four spaces on their own worktrees, a read-only MCP server (`fake-mcp.mjs`, plain JSON-RPC over stdio, no network) confirmed in each repo's `.strukt/mcp.json` and app-wide, a dashboard on it in each project and in Home, and an app-wide API source with a second Home dashboard on it. The engine is the bundled one, started with the bundled CLI (`strukt daemon start`). Your own Strukt data and editor look are never touched. The editor look is set to the built-in dark theme so nothing is fetched from Open VSX.
- `app.ts`: launching the packaged app with its own Electron profile, moving through the switcher, and probes that time an input to the paint that shows its result, in the window or inside an editor frame.
- `sample.ts` and `leaks.ts`: the soak's samples and leak checks.

Both need the e2e build (it lets Playwright attach):

```bash
STRUKT_E2E=1 pnpm --filter @strukt/desktop package
```

## Budget tests

```bash
cd apps/desktop && npx playwright test e2e/budgets.spec.ts   # or: pnpm test:e2e (all e2e tests)
```

Each measure runs twice to warm up, then the median of the rest is compared with its budget. Every result (median, p95, max, sample count) goes to `apps/desktop/test-results/budgets.json` with the machine it ran on. A breach fails the test. All measures are recorded either way. CI skips them: GitHub's shared macOS runners are slower than the Mac the budgets are for, so run them on a Mac before a release.

| Measure                     | From → to                                                                                                                      | Budget (median) |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | --------------- |
| Cold start, shell           | Spawning the app → the window lists the engine's spaces and answers ⌘K                                                         | 3 s             |
| Cold start, editor          | Spawning the app → the editor of the space it reopens on is restored (the frame's `restored` milestone)                        | 3 s             |
| The same, engine stopped    | As above, after `strukt daemon stop`, so the app starts the engine (after a restart of the Mac, say)                           | 3 s each        |
| Space switch                | Asking for another space whose editor is warm → that frame painted (the frame's `shown` milestone, the pool's `switch` timing) | 150 ms          |
| Tab switch                  | ⌥⌘→ or a click on a tab → the paint that shows the other file (the active editor's `data-uri` changed, then one frame)         | 50 ms           |
| Tab switch while AI streams | The same, while the space's AI streams six queued answers                                                                      | 50 ms           |
| Open a file                 | A click on a file in the explorer → the paint that shows it, the first time it opens                                           | 150 ms          |
| Project page                | A click on a project in the sidebar → its page with its Spaces card                                                            | 300 ms          |
| Project dashboard           | The Dashboards tab → its widgets with their rows                                                                               | 300 ms          |
| Home dashboard              | Home's Dashboards tab → its widgets with their rows                                                                            | 300 ms          |

`e2e/editor-perf.spec.ts` covers the same editor paths against a test engine with the real editor server, and adds p95 limits, a white-flash check and the messages the frame posts the window. Set `STRUKT_E2E_TRACE=1` to also save a Chrome trace of the tab switches (`test-results/editor-perf-trace.json`, open it in Chrome's Performance panel).

## The soak

```bash
STRUKT_E2E=1 pnpm --filter @strukt/desktop package
pnpm soak                      # 8 hours (480 minutes)
pnpm soak --minutes 45         # a shorter run, to check the harness or a fix
```

Options: `--minutes` (default 480), `--sample-seconds` (60), `--warmup-minutes` (a sixth of the run, at most 10), `--out <dir>` (default `apps/desktop/test-results/soak-<time>`), `--keep` (keep the temp data folder to look at afterwards), `--trace-listeners` (reload the window with a tracker that keeps each live listener with its target and where it was added, and write their growth by source to `listeners.json`: the way to find which code a listener trend comes from).

While it runs:

- Each space's AI gets a message about every 45 seconds after a file in its folder changed (the fake agent reads, answers and streams its reply).
- Each space's run command prints a line every second, and a terminal in the first space's editor prints `date` and `ls` every second.
- The window moves between the spaces every few seconds, always coming back to the first one (so its editor stays loaded for the whole run while the other three sleep and wake in turn), opens a file and goes round the tabs.
- Every sixth move it opens a project page and its dashboards. Every ninth, Home's chat (a turn through the composer) or Home's dashboards. Dashboards refresh every minute from the read-only MCP server.
- Every minute it makes a read-only MCP call through the builder's sample (the path Home and the dashboard builder use) and refreshes a Home dashboard on an API source. The API is answered in memory by the engine behind the real outbound guard (`STRUKT_FAKE_API=1` with the fake agent, `apps/daemon/src/fakeApi.ts`), so nothing reaches the network.
- At 40% of the run it kills the app-wide MCP server's process and makes the API answer 503. Until 55% it checks every 10 seconds that the engine still answers. Then the API answers again and the server is checked again. The run counts as unhealthy if the engine missed a check or either integration didn't come back. `summary.md` says when the failures went in and whether both came back.

Every sample (a minute by default) records:

| Part              | What                                                                                                                |
| ----------------- | ------------------------------------------------------------------------------------------------------------------- |
| App main process  | memory, heap, memory outside the heap (buffers) and private memory, timers, other handles, open files               |
| Window            | memory, heap after a forced GC, DOM nodes, elements and event listeners in and outside the AI chats, live intervals |
| Each editor frame | the same. The first space's frame is tracked on its own as the long-lived one                                       |
| All app processes | total memory, renderer count, GPU memory                                                                            |
| Engine            | memory, heap, timers, handles, open files, child processes (MCP servers, run commands, git), from `health`          |
| Editor server     | memory of the server and its extension hosts, by part too, process count, open files                                |
| Database          | size of the file and its WAL, and row counts of the tables that grow with use                                       |
| Governor          | the spaces' processes as the governor counts them (physical footprint) next to `ps` for the same pids               |
| Responsiveness    | median tab switch, space switch and file open over the last minute                                                  |

Results go to the output folder: `samples.json` and `samples.csv` (rewritten after every sample, so a run you stop early still has its data), `errors.log`, and at the end `summary.json` and `summary.md`. The summary fits a growth rate per hour to each series after the warm-up (memory that a garbage collector frees in bursts is fitted on the lowest value of each window: 5 samples, 15 for the engine's heap) and flags a leak when the rate and the growth over the run are both above the thresholds in `perf/leaks.ts`. Growth with a known cause is marked **known** instead, with the cause and how much per occurrence, and still counts as a leak when it grows faster than that cause explains. The window's elements and event listeners count only those outside the AI chats (the space, Home and review chats, each marked `data-conversation`): a chat grows with every turn by design and its chapter bounds it. The listeners inside them are counted on each chat's subtree through DevTools. At the end the soak closes the app, and kills it after 20 seconds: with work running the app asks before it quits and nobody answers. `pnpm soak` exits 1 when it flags a leak or the app stops answering (ten failed steps in a row). `pnpm soak --analyze <dir>` checks an earlier run's samples again with the current rules.

### Today in the soak (D36.20)

With `STRUKT_FAKE_CALENDAR=1` on the fake agent, the engine reads a calendar address on `calendar.soak.test` answered in memory, behind the real outbound guard and ICS reader: a meeting every 20 minutes lasting 15, with one moved, one cancelled and one added every 10 minutes. The soak turns Today on, approves the plan, reads Today every fifth minute, a meeting's prep every seventh and the standup every eleventh, starts a 25 min focus every 2 hours and ends the day at 90%. From 40% to 55% the calendar answers 503, then a broken file, then 6 MB. It fails when an approved start ran twice or there were more alerts than meetings.

`pnpm orca:soak --repo <a test repo>` runs the Strukt plugin for 4 hours on a test repo with fixture gh answers and a fixture calendar (development builds only) and samples the worker's memory and the plugin's database every minute.

## The feature sweep

```bash
STRUKT_HOME=/tmp/sw/h pnpm demo:seed /tmp/sw
STRUKT_HOME=/tmp/sw/h pnpm strukt daemon stop
pnpm sweep --home /tmp/sw/h --fresh /tmp/sw0/h --minutes 360
```

Runs beside the soak, on the demo workspace. Each round visits every main view and its tabs, every Settings section in a light and a dark theme, Home's chat, each space in Editor, AI and Overview, the terminal, a new space with an AI turn that calls `run_code`, fast switching, and nine CLI commands. Every page is checked for console errors, page errors and `undefined`, `NaN` or `[object Object]` in its text. `--fresh` walks onboarding on an empty home first. Approval cards a turn raises are answered with Allow once, as a person at the Mac would. Rounds start about every 10 minutes until `--minutes` pass, or after `--rounds`. Results go to `--out` (default `./sweep-<time>`): `sweep.log`, `findings.jsonl`, `counts.json`, `summary.json` and first-round screenshots. It exits 1 when a step failed.

### Running the full soak before 1.0

1. Use an Apple silicon Mac on power, with sleep off for the run (`caffeinate -dimsu` in another terminal) and nothing heavy running.
2. Build the e2e app from the commit you mean to tag, then run `pnpm soak` from the repo root. It takes 8 hours and a few minutes for setup. Don't use the Mac meanwhile: the window moves by itself and takes key presses.
3. Check `summary.md`: no leaks flagged, the app answered to the end, and the responsiveness columns in `samples.csv` stay within the budgets above all the way through.
4. Attach `summary.md` (and `samples.csv`) to the release notes draft.

A shorter run (45 minutes) catches fast leaks and checks the harness. Slow ones only show over hours, which is why the full run comes before every release that matters.

## Results

Measured on an Apple M-series Mac with 16 GB (6 November 2026), on the e2e build of `build-integration` with D19.3.

**Budgets** (median of the measured runs after two warm-ups, p95 in brackets):

| Measure                     | Before the fix below | Now             | Budget |
| --------------------------- | -------------------- | --------------- | ------ |
| Cold start, shell           | 312 ms               | 314 ms (332)    | 3 s    |
| Cold start, editor          | 595 ms               | 610 ms (624)    | 3 s    |
| Cold start, engine stopped  | 1.09 s / 1.20 s      | 1.11 s / 1.21 s | 3 s    |
| Space switch                | 35 ms (p95 77–110)   | 26 ms (38)      | 150 ms |
| Tab switch                  | 21 ms (p95 40–43)    | 21 ms (25)      | 50 ms  |
| Tab switch while AI streams | 20 ms (24)           | 20 ms (23)      | 50 ms  |
| Open a file                 | 36 ms (38)           | 35 ms (38)      | 150 ms |
| Project page                | 16 ms (17)           | 15 ms (18)      | 300 ms |
| Project dashboard           | 33 ms (34)           | 33 ms (35)      | 300 ms |
| Home dashboard              | 33 ms (34)           | 33 ms (35)      | 300 ms |

**The editor tab lag.** Profiled with a Chrome trace of the window and the frames (`STRUKT_E2E_TRACE=1`) and Event Timing in each frame. A tab switch costs the frame about 7 ms in the key handler and 5 ms in the next animation frame, then paints (21 ms from the key to the paint, no long tasks, and the window does nothing meanwhile). The input-to-presented-paint time is 48 ms in a frame against 32 ms in the window's own page: an editor frame is its own process, and its pictures reach the screen one display frame later. What did make tabs and switches lag was a bug in the frame pool: the editor slot listed its iframes most recent first, so every switch moved one iframe in the page, and a moved iframe reloads. Each warm space switch rebooted an editor in the background (a new workbench, extension host and TypeScript server), which took the CPU while you worked in the other one. Three editors, opened and then switched between nine times, had loaded 13 times. Frames now keep a fixed order (`apps/ui/src/editor/EditorFrames.tsx`). The budget test fails if a warm switch loads an editor, and the soak counts editor loads. The space switch's p95 went from about 100 ms to 38 ms and the tab switch's from 43 to 25 ms.

**45-minute soak** (4 spaces; 239 agent turns, 26 Home turns, 474 space switches with 234 editor wakes, 1,896 tab switches, 494 files opened, 78 project pages, 104 dashboards, no errors):

- Flat: the app's main process (heap 8 MB, 230 MB memory, its timers, handles and open files), the window's heap (11–12 MB after GC) and intervals, renderer count, the engine's memory (about 205 MB), timers, handles, open files and child processes, the editor server's process count, the database (about 1 MB an hour) and the responsiveness (tab switch 23–26 ms, space switch 20–24 ms from start to end).
- Known: the editor server keeps about one open file per editor that woke (a file watch of the extension host that went away), 281 after 234 wakes. The soak wakes an editor every 10 seconds. A day of work wakes a few dozen. It is cleared when the editor server restarts (after 10 idle minutes). It was a leak in the server, fixed on 9 November (below). Before the fix above it was one per space switch too.
- Known: the window's DOM and listeners grow with the conversation on screen (about one listener and ten elements per turn), which its chapter bounds.
- To confirm in the 8-hour run: the engine's heap (a 35–64 MB sawtooth, its fitted floor rose 4 MB, within noise at 45 minutes), the long-lived editor's heap (75 → 84 MB with a terminal printing every second) and the editor server's memory (3.04 → 3.15 GB for three loaded editors with their extension hosts and TypeScript servers).

**Switches under memory pressure (8 November 2026).** On a busy Mac (36–44% free during the run) the budget run timed out before this fix: the governor counted memory as tight, every warm editor but the active one slept, and each space switch was a wake (669 ms, with a new extension host and language servers) instead of a switch. While memory is only tight, one other editor now stays loaded (none when critical), so going back and forth between two spaces stays warm. Hidden editors also stop polling Strukt (AI changes every 5 s, the run state every second while it runs, the agent log) and catch up when shown, and files the AI didn't touch get no decoration calls on a tab switch. The budget test now fails at once when a warm switch reloads an editor. After the fix, on the same Mac: space switch 29 ms (p95 37), tab switch 20 ms (24), tab switch while the AI streams 24 ms (29), open a file 43 ms (51).

**The soak's three flags (9 November 2026).** A 30-minute soak on main flagged the window's event listeners (416 → 577, 424 an hour), the app's main process memory (242 → 267 MB, 63 MB an hour, heap flat) and the editor server (3.18 → 3.33 GB, 328 MB an hour). What each was:

- **Window listeners: the soak's own probe.** `pnpm soak --trace-listeners` counts each live listener by its target and where it was added. The only one that grew was the `load` listener React puts on an iframe, on editor iframes no longer in the page: 101 of them after 20 minutes, about one per editor that slept and woke. A heap snapshot of the window showed them held by DevTools global handles: the soak's `editorFrame()` took an element handle on every visit and never let go, so each iframe it had touched stayed in the window's heap. The app itself adds 0.2 listeners per wake. The 6 November trend was the same thing. Fixed in `perf/app.ts`. `e2e/window-listeners.spec.ts` now wakes editors while looking inside them, and fails without the fix (4 listeners per round of wakes, 0 with it).
- **Window listeners: one collection is not enough.** On 9 November `window-listeners.spec.ts` read 19 more listeners than before a Home chat, with the same live listeners on every object of the page (counted through DevTools). A second collection brought the count back down. One collection can leave listeners that were already removed in DevTools' counter, so the spec now collects until two counts in a row agree.
- **App main process memory: not a leak.** Its private memory stayed flat (65–80 MB at the low points) in a 60-minute run, and the fitted growth there was -4 MB an hour. The swings came from memory outside the heap going between 4 and 44 MB: each editor that loads reads about 20 MB of workbench, which was read whole into buffers and freed at the next garbage collection. Frame files are now streamed from disk (`apps/desktop/src/editor.ts`), and that memory stays at 4–12 MB. What `ps` shows as resident still rises to about 300 MB, but most of the rise is memory the allocator freed and macOS counts as resident until it needs it back: the physical footprint stayed at 84–88 MB (`footprint <pid>`, 84 MB of it reclaimable).
- **Editor server: a real leak, in the server.** Split by part, all of it was the server process itself (166 → 567 MB in 60 minutes, no plateau, about 1.3 MB per editor that loaded), while extension hosts and TypeScript servers stayed flat. Heap snapshots of the server (it takes `SIGUSR1` for its inspector) showed one closed connection kept per editor load, with its compression buffers and about six file watches. When a connection ends, the server's file system channel disposed the session's watcher but kept its watch requests, and the watcher's file watches stayed open (they close only on a delayed update that disposing cancels). The open files that the soak had counted as a "known" cause were the same leak: TypeScript's watch on its own `package.json`, made through the editor, one per extension host. Strukt now patches the pinned server as it installs it (`packages/editor/src/serverPatches.ts`): when a session ends, its watch requests are dropped and its watches stopped. From the 12th to the 56th editor load the server's heap went from 28 to 56 MB before, 23.4 to 23.9 MB after, and its open files stayed flat. A test fails if a new pin no longer takes the patch, and the soak no longer treats the open files as known.

After the fixes, a 60-minute soak (4 spaces; 319 agent turns, 35 Home turns, 626 space switches with 309 wakes, 2,504 tab switches, 646 files opened, 103 project pages, 137 dashboards, the MCP server killed and the API down from 24 to 33 minutes and both back, no errors) flagged nothing:

| What                              | First → last (after the warm-up) | Growth an hour |
| --------------------------------- | -------------------------------- | -------------- |
| Window event listeners            | 379 → 463                        | 63             |
| App main process memory           | 292 → 306 MB                     | 3 MB           |
| App main process heap             | 9.1 → 10.2 MB                    | 1.5 MB         |
| Editor server and extension hosts | 3.24 → 3.10 GB                   | -140 MB        |
| Editor server process             | 268 → 281 MB (184 at the start)  | flat from 10 m |
| Editor server open files          | 45 → 45                          | 0              |
| Engine heap                       | 81 → 87 MB                       | 3.4 MB         |
| Tab switch, space switch          | 27 → 22 ms, 35 → 32 ms           | flat           |

The window's listeners still grow a little with the conversation on screen (about 0.15 per element of it, inside the known cause).

**8-hour soak of 0.9.0-alpha.9 (9 to 10 November 2026).** 2,557 agent turns, 4,986 space switches with 2,489 wakes, 19,944 tab switches, the MCP server killed and the API down from 192 to 264 minutes and both back. No leaks flagged. Tab switches 23–26 ms and space switches 32–37 ms, flat. The three errors were the harness's own (sampling an editor frame that had no CDP session of its own yet). It now skips that frame for the sample. Local diagnostics watched the run, and their findings led to the fixes of 10 November: the memory level's margin and hold (ADR 0005), the window's listener count, the headless diagnostics command and failed MCP and API calls in the log (ADR 0033).

**Editor wakes in that soak.** The worst wake p95 per diagnostics window rose from 434 to 682 ms, under the budget. Per hour, from the engine's own samples (5.2 wakes a minute throughout):

| Hour            | 0   | 1   | 2   | 3   | 4   | 5   | 6   | 7   |
| --------------- | --- | --- | --- | --- | --- | --- | --- | --- |
| Wake p50 (ms)   | 441 | 316 | 369 | 363 | 323 | 391 | 449 | 547 |
| Wake p95 (ms)   | 491 | 376 | 433 | 434 | 385 | 459 | 517 | 612 |
| Mac free memory | 38% | 36% | 37% | 36% | 36% | 35% | 33% | 33% |

The editor server stayed flat over the same hours (2.7–2.9 GB with its extension hosts, 3 extension hosts, about 6 TypeScript servers, the server process 230–275 MB). So the server doesn't slow down with time. The slower wakes follow the Mac's free memory (correlation −0.43 with wake p50), and the last two hours are when free memory hovered at the tight line. A wake starts a new extension host and its language servers, which costs more while macOS compresses memory. Wakes never overlap in the window: an editor that slept loads only when you open its space, one at a time, so waking warm frames in parallel isn't possible to gain from. No change was made. With the level's hysteresis (ADR 0005), memory hovering at 30% no longer trims the warm editors on every flap, so fewer switches become wakes. The wake's phases (opened, script, initialized) are measured in the window but not yet reported to diagnostics. Report them before tuning the wake itself.

### Soak and sweep, 20 November 2026

225 minutes on the e2e build with the calmer window, Spaces today and the terminal dock, beside a 3 hour sweep of 15 rounds (1,228 steps: every view, tab and Settings section in both themes, each space in three views, the terminal, 15 new spaces with AI turns and code runs, 540 fast switches, 135 CLI commands). The app answered to the end, and the MCP server and API came back after the failure window. Every series stayed under its threshold but one: memory of all app processes rose 150.1 MB/h against 150, all in the first half (1,739 → 1,930 MB, then 1,952 MB at the end). It is the long-lived editor's renderer outside its heap (368 → 631 MB, heap 77 → 94 MB): watch it on the next long run. What the runs found, all fixed:

- The editor's terminal ligatures addon threw "channel is not a function": its cache imports Node's `diagnostics_channel`, which the browser build left empty. The editor frame now aliases it to a stand-in.
- ⌃\` in the editor opened the editor's own terminal panel, not the space's dock: the keyboard ran the workbench's handler past the wrapped command service. The frame registers its own handlers for the terminal commands, and opening the dock no longer also starts a terminal (one ⌃\` made two).
- The sweep found no views in the redesigned sidebar (no list to select), tried to open a space it had archived, and stopped on a tab that left the row. The soak waited on a card for the project's builds tool while the app-wide one was down. Harness fixes, in `perf/`.

### Space switches and the quit, 23 to 24 November 2026

A 380-minute soak of main flagged one series, and the sweep beside it had to kill the app at the end:

- **Space switch time, 31 → 93 ms.** Flat at about 30 ms for 98 minutes, about 55 ms from the moment the long-lived editor reloaded (the editor server slept at 15% free memory), then up about 10 ms an hour to the end. Window heap, DOM and listeners stayed flat, and tab switches and file opens (timed inside one frame) stayed at 26 and 40 ms.
- **Cause: two clocks, not a slower switch.** The pool started a switch on the window's clock and ended it on the time the frame wrote into its `shown` message (`performance.timeOrigin + performance.now()` in the frame's own process). That sum drifts from the wall clock as a process ages, by a few ms an hour on a Mac as the system clock is corrected (node measured about 7 ms an hour on 24 November). While the window and the long-lived frame were the same age the drift cancelled out. Once the frame reloaded, every switch read the window's whole drift since launch on top. The frame reloaded six more times after that and the switch time never came back down, which a leak in the frame would have done.
- **Fix:** the pool times every switch and load on the window's own clock, when the frame's message reaches it, so a frame's clock never enters a timing (`apps/ui/src/editor/pool.ts`). Frames send `Date.now()` as their `wall` for the harness. The visibility notes the window keeps per frame load are also let go when the frame sleeps or reloads.
- **Quit after the sweep: the quit question, unanswered.** On the demo workspace spaces are working or waiting for you, so quitting asks what happens to running work, and nobody answers in a run. The app was waiting on that dialog, not on a slow shutdown. The quit itself, timed from the request to the process's exit, took 0.2 to 0.4 s (`before-quit` 5 ms, the engine's answer and the question about 10 ms, `will-quit` about 110 to 270 ms). Runs now answer it "Keep working", its default, as a person would, record the quit's time and steps, and report a quit over 5 s (`quitApp` in `perf/app.ts`, used by the soak and the sweep).

`pnpm perf:switch-quit` checks both in a few minutes: it switches between two warm editors, ages the window's clock by 60 ms (what a window drifts in several hours) and switches again, then wakes editors and times the quit. `--home <folder>` times only the quit on an existing data folder, and `--no-answer` leaves the question open.

| Measure                                        | Before            | After            |
| ---------------------------------------------- | ----------------- | ---------------- |
| Switch, fresh window (median, p95)             | 26 ms (36)        | 26 ms (38)       |
| Switch, window clock 60 ms older (median, p95) | 86 ms (95)        | 28 ms (38)       |
| Quit, soak fixture                             | 0.17 s            | 0.40 s           |
| Quit, demo workspace, question open            | killed after 20 s | 0.22 s, answered |

## Local diagnostics while you work

The soak runs a script. Local diagnostics (ADR 0033) watch the real thing. Turn them on while you use Strukt on your own work, then let a Claude session map what they find:

```bash
pnpm strukt diagnostics start                  # or Settings › Advanced › Diagnostics
claude --model claude-haiku-5-5 "/loop 20m /strukt-diagnostics"   # from this repo
pnpm strukt diagnostics summary --since 4h     # read it yourself
pnpm strukt diagnostics export --since 1d --json > diagnostics.json
```

For one run from a script, `strukt diagnostics` prints the command. It passes `--allowedTools` and closes stdin, because `claude -p` ignores the diagnostics folder's `.claude/settings.json` until the folder is trusted interactively. Without it every command is refused. `Write(...)` rules aren't honoured (the skill uses Edit), and chained commands are refused, so the skill runs each `strukt` command alone. `strukt` must be on the PATH (Settings › Advanced › strukt command).

The engine samples what the soak samples, from the inside: its memory, heap, handles, CPU and event loop lag, every process group the governor sees (spaces, the editor server, MCP servers, Strukt itself), each procedure's latency, MCP, API and model calls, agent turns with their tokens, housekeeping jobs, the window's long tasks, stalled frames, DOM, heap, listeners, space switches, round trips and app processes, the governor's decisions, and the engine's warnings and errors deduplicated. The summary fits growth per hour on the low points (as the soak does) and flags it above the thresholds in `apps/daemon/src/diagnostics/summary.ts`, finds spikes with what ran in that sample, and checks budgets (procedures 250 ms at p95, window round trips 300 ms, space switches 150 ms). The `strukt-diagnostics` skill (`.claude/skills/`, generated by `pnpm docs:generate` from `packages/shared/src/diagnosticsSkill.ts`) keeps `findings.md` in the data folder's `diagnostics/` with evidence, severity and the code area for each finding. It reads only through `strukt`, and spends tokens only while you run it.

What it doesn't see yet: tab switches inside an editor frame and language server restarts (each frame is its own page), and listeners added before recording started or added `once`. The window counts a listener only when it saw it added, and subtracts only those (it read as low as −24,000 in the 8-hour soak when it subtracted every removal). Use the soak for exact counts.

**Its own cost**, measured on 9 November 2026 on an Apple M-series Mac, a dev engine in an isolated `STRUKT_HOME` with the real governor, sampling every 15 s for 4 minutes while the CLI called the engine three times every 2 s: 2.5 ms and 2.9 ms of CPU per sample (at most 5.3 ms), 0.021% of one core, about 370 KB an hour on disk at 15 s (about 95 KB an hour at the default minute). Off, it costs nothing: no timers, observers or log tap run, and the window sends nothing. Sampling waits while memory is critical or worse.

## The editor under load and when things break (8 November 2026)

`e2e/editor-stability.spec.ts` (packaged app, fake agent, results in `test-results/editor-stability.json`) and `e2e/window-listeners.spec.ts`. Measured on the same 16 GB M-series Mac while other test runs shared it, so the times are upper bounds.

| What                                          | Result                                                                                                                                                                                                    |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Three projects, four spaces with editors open | Each editor opened in about 1.0 to 1.1 s. The app took about 2.3 GB in all: the window about 210 MB, each editor frame 390 to 480 MB.                                                                     |
| 50 open files in one space                    | All 50 tabs kept. Opening a file took 18 to 30 ms (median), at most 89 ms. Going back to an open tab took about 30 ms. That editor's frame grew from about 470 to 600 MB.                                 |
| Reload of the window                          | The 50 tabs came back. Your edit was kept (the editor had saved it). The active tab and cursor can come back as the workbench last saved them: once it reopened `f50.ts` instead of the file you were on. |
| Restart of the app                            | Each space's editor came back. The space with 50 tabs woke in about 0.5 s, on the file you were on, with your edit.                                                                                       |
| You type while the AI edits the same file     | No edit lost: your line and the AI's change were both in the file. No conflict showed, because the editor had already saved your line (see auto save below).                                              |
| A TypeScript language server killed           | Started again by itself. A notice said "The JS/TS language service crashed."                                                                                                                              |
| The extension hosts killed                    | A notice said "The remote extension host terminated unexpectedly. Restarting…". Typing went on.                                                                                                           |
| An extension that fails as it starts          | The editor stayed usable, but no notice said why: the workbench only writes it to its log.                                                                                                                |
| The terminal                                  | Opened in the space's folder. A loop kept running while another space was on screen and stopped on ⌃C.                                                                                                    |
| Window event listeners (the 6 November trend) | Flat: about one listener per AI turn on screen, released when the conversation leaves the screen. Warm switches, wakes, Home, project pages and Home's chat add none.                                     |

The other trend of 6 November, space switches going from about 28 ms to 200 ms after 1h50, matches the editors put to sleep under memory pressure in that run: the warm editors went from three to one or two when the Mac's free memory hovered at the governor's threshold (30 to 34% free, swap at 74%), so most switches became wakes. The fix of 8 November above keeps one other editor loaded while memory is only tight. The 30-minute soak that would confirm both trends did not run: other agents' test runs had the Mac at a load average of 40 to 68 for much of the evening.

## Limits of embedding VS Code's workbench

What Strukt inherits from running VS Code's workbench in a page, against a VSCodium editor server, and what was seen in the runs above.

- **Auto save.** The workbench in a page saves a file about a second after you stop typing (`files.autoSave` is `afterDelay` in web builds). An unsaved edit rarely exists, so the AI's next turn sees your typing, and a reload or restart loses nothing. Turn it off in the editor settings to work the desktop way.
- **State on reload.** The workbench saves its layout and open editors as it goes, not when the window reloads. A reload can bring back the active tab and cursor from a few seconds earlier. Quitting the app saves them.
- **Extension failures are quiet.** An extension that fails as it starts is only in the workbench's log, and Strukt hides the Output panel (Show Logs on an editor error opens nothing you can see). A notice from the frame was tried and held back: listening on the extension service made the workbench's start stall in two of three runs.
- **The terminal's environment.** Setting the space's port (`PORT`) and id through the workbench's terminal settings stalled the workbench's start. Since R3-4 the frame sets them through the workbench's terminal environment service instead, before any terminal starts.
- **A start that stalls.** A few times an editor never finished connecting to the editor server (its file tree stayed empty, and the workbench logged that its extension service had held a lock for 30 s), most often while the Mac was very busy. Switching away and back, or a reload, recovers it.
- **Files the AI creates.** The editor server's file watcher could take 7 to 40 s to list a new file on a busy Mac. Strukt now refreshes the explorer when a turn ends with changes.
- **One renderer per editor.** Each space's editor is its own page and process, about 400 MB with the TypeScript server warm. The warm pool (three by default) and sleeping editors are how Strukt keeps that in bounds.
- **Extensions come from Open VSX only.** Some language extensions there have no macOS build (see `languages.md`).
