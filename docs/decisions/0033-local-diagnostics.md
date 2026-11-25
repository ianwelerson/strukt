# 0033: Local diagnostics, and a Claude session that maps them

Status: accepted on 9 November 2026.

## Decision

The engine has a diagnostics recorder, off by default. `diagnostics.record` (Settings › Advanced › Diagnostics, or `strukt diagnostics start` and `stop`) turns it on. While on, it samples every `diagnostics.intervalSeconds` (60 by default):

- The engine: memory, heap, live handles, CPU and event loop lag (p50, p99, max).
- The governor: free memory, swap, level, slots, what it holds and froze, editors asleep, and every process group summed by kind and space (agents, tools, servers, MCP helpers, the editor server, Strukt itself). Its decisions (`governor.*` events) go in with the free memory they were made at.
- Every query and mutation's latency and errors by procedure (timed in the tRPC middleware), housekeeping job durations (dashboards, PR polling), engine step failures and timeouts, and editor server restarts.
- MCP, API and model calls from the calls table: count, errors, p50, p95 and time to first byte, by service and MCP tool. Agent turns by space: count, failures, interruptions, duration and token counts.
- From the window, once per sample: long tasks, stalled frames, DOM nodes, heap, listeners added while recording and still alive, space switches and editor loads, round trips to the engine per procedure, and the app's processes by type.
- Warning and error log lines, deduplicated by fingerprint (level, part, message and error with ids, numbers, paths and quoted text folded), with counts and one example.
- Event counts by type, so a spike shows what was happening.

Samples are JSON lines in `<data>/diagnostics/samples/`, one file per UTC hour (folder 0700, files 0600), capped by `diagnostics.maxMb` (64) and `diagnostics.keepDays` (7), oldest hours first. Every record goes through the logger's redactor before it is written. Sampling waits while memory is critical or worse.

`strukt diagnostics summary` and `export` read them back. The engine does the counting: growth per hour fitted on the low points (like the soak), spikes far above the median with that sample's activity, repeated errors, slow procedures and calls against budgets, and governor decisions that look off (acting while memory was fine, flapping, holding work with room, staying critical with nothing done).

The Claude session is a Claude Code skill, `strukt-diagnostics`. The engine writes it into `<data>/diagnostics/.claude/` when recording starts, with settings that allow only the three read commands and the findings file, and deny reading the samples, the database and the logs. The repo has the same text in `.claude/skills/` (generated). The owner starts it in a terminal: `claude --model claude-haiku-5-5 "/loop 20m /strukt-diagnostics"`. It keeps `<data>/diagnostics/findings.md`: each finding with evidence, severity and where in the code to look.

## Why

- The owner wants to watch Strukt while using it on real work, find leaks, slow paths and wrong decisions, and have them mapped, without an external service.
- The pieces existed (the soak's samples, `health`'s vitals, the calls table, the governor's events), but only the soak put them together, and only on a scripted run.
- JSON lines in their own folder, not database tables: no migration, nothing added to the database the engine depends on, whole hour files pruned cheaply, and the folder can be deleted at any time.
- Numbers and fixed names only from the window (a strict schema on both sides of the bridge), a whitelist of log fields, and no call error texts or names other than MCP tool identifiers. With the redactor on top, no secret, prompt, file content or chat text can reach the samples. Tests check it.
- The summary does the arithmetic so a small model is enough, and each run reads a few kilobytes. The session reads through `strukt` only, so it sees what you would see.

## Consequences

- No telemetry: nothing is sent anywhere, and nothing runs unless you turn it on. The Claude session spends tokens only while you run it.
- The recorder costs a few milliseconds and about a millisecond of CPU a sample, and some hundreds of kilobytes an hour on disk (measured in `docs/testing/performance.md`).
- Not covered yet: tab switch times inside editor frames and language server restarts (each frame is its own page), and listeners added before recording started or added `once`, which the window doesn't count.
- The plan needs republishing to its artifact URL.

## Amendment (10 November 2026): the listener count, headless runs and failed calls

An 8-hour soak showed three gaps.

- **The window's listener count went negative** (as low as −24,000). It counted adds minus removes, so removing a listener added before recording started was subtracted. It now counts a listener (target, type, callback and capture, as the DOM does) only when it saw it added, subtracts only removals of those, and drops a target's listeners when the target is collected or a listener's abort signal fires. It can't go below zero or above what it saw added and not removed.
- **`claude -p` ignores the diagnostics folder's settings** until you trust the folder in an interactive session, so every command was refused. The printed command now passes the allowed tools itself (`--allowedTools`), with stdin closed. `Write(...)` rules aren't honoured, so the findings file is edited with `Edit`, and the skill runs one `strukt` command at a time, because chained commands are refused.
- **Failed MCP and API source calls never reached the warning log**, so an outage left nothing to read. Each failure is now logged at warn with the server or source name and the redacted error, once a minute per name and error.
