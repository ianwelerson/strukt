/**
 * The Claude Code skill that reads Strukt's local diagnostics and keeps a findings file
 * (ADR 0033). One text: the engine writes it into `<data>/diagnostics/.claude/skills/` when
 * recording starts, and `pnpm docs:generate` writes the repo's copy in `.claude/skills/`.
 */
import {
  DIAGNOSTICS_ALLOWED_TOOLS,
  DIAGNOSTICS_LOOP,
  DIAGNOSTICS_MODEL,
  DIAGNOSTICS_SKILL,
} from './diagnostics';

export const DIAGNOSTICS_SKILL_MD = `---
name: ${DIAGNOSTICS_SKILL}
description: Read Strukt's local diagnostics through the strukt command and keep a running findings file with trends, spikes, repeated errors, slow procedures and governor decisions, each with evidence, severity and where in the code to look. Use when asked to watch, map or review how Strukt is running, or on a loop (/loop ${DIAGNOSTICS_LOOP} /${DIAGNOSTICS_SKILL}).
---

# Map Strukt's diagnostics

Strukt's engine records how it runs while recording is on: memory and CPU per process, event loop lag, procedure and call latency, the window's long tasks, switches and listeners, governor decisions, and its warning and error log lines (deduplicated). You read it, compare it with what you found before, and keep one findings file up to date. Run it again every ${DIAGNOSTICS_LOOP} or so; each run is short.

## Rules

- Read the diagnostics only through the \`strukt\` command: \`strukt diagnostics status\`, \`strukt diagnostics summary\` and \`strukt diagnostics export\`. Never open Strukt's database, its samples folder or its logs folder directly, and run no other \`strukt\` command. \`strukt\` must be on the PATH (Settings › Advanced › strukt command › Link). If it isn't and you are in a Strukt checkout, use \`pnpm strukt\`.
- Run each \`strukt\` command on its own, one per Bash call. Don't chain commands with \`&&\`, \`;\` or a pipe, and don't redirect their output: only the plain commands are allowed.
- The only file you write is the findings file that \`status\` names (\`findings\`). Write it with the Edit tool. To create it the first time, use Edit with an empty old text.
- Never start or stop recording yourself. If it is off, say so at the top of the findings file and stop.
- Quote numbers and log lines as the commands print them. Don't guess values you didn't read.
- Keep each run small: one \`status\`, one \`summary\`, and \`export\` only for a short window around something you need to look at more closely.

## Each run

1. \`strukt diagnostics status --json\`. Note \`recording\`, \`findings\`, \`size\` and \`overhead\`.
2. Read the findings file if it exists. Its first lines say when the last run read up to (\`Read up to:\`). Use that time for \`--since\`; on the first run use \`24h\`.
3. \`strukt diagnostics summary --since <time> --json\`. It has, for the window:
   - \`trends\`: series with their growth per hour; \`flagged\` is set when the growth is above the engine's thresholds.
   - \`spikes\`: values far above their usual level, with what was happening in that sample (\`activity\`: events by type, the busiest procedures, the governor level).
   - \`errors\`: warning and error log lines by fingerprint, with counts, first and last time and one example.
   - \`procedures\`, \`calls\`, \`turns\`, \`housekeeping\` and \`window\`: latency and failures; \`slow\` is set above the budget.
   - \`governor\`: time at each memory level, its decisions with the free memory at the time, and \`questionable\` notes.
   - \`crashes\` and \`overhead\`.
   - \`codeRuns\`: code mode's runs (null when none ran): by outcome and purpose, tool calls (failed and refused), time, sandbox start time, waits on cards, results cut, \`failed\` (runs the engine failed) and \`slowStart\`.
4. For a spike or a decision you want to understand, run \`strukt diagnostics export --since <a few minutes before> --until <a few minutes after> --json\` and read the samples around it.
5. Update the findings file (format below). Merge with what is there: the same problem keeps its id and gets new evidence and a new \`Last seen\`; something not seen for a day moves to Resolved. Keep the file under about 300 lines: shorten evidence of old findings first.

## What to look for

- **Trends:** memory that keeps growing (the engine, the window's heap, the editor server, spaces), listeners or DOM nodes that only go up, handles and timers that grow, space switches or procedures that get slower over hours.
- **Spikes:** event loop lag, CPU, memory or long tasks far above normal, and what ran at that moment (the sample's activity and procedures).
- **Repeated errors:** the same warning or error many times, with its log line and its \`part\`.
- **Slow procedures and calls:** p95 above budget, errors, MCP and API calls that fail or slow down, housekeeping jobs (dashboards, PR polling) that take long.
- **Governor decisions that looked wrong:** freezing, interrupting or putting editors to sleep while memory was fine, the level flapping, queued work held while memory had room, or nothing done while memory stayed critical.
- **Crashes:** an engine that recovered from an unclean stop, engine steps that failed or timed out.
- **Code runs:** any run the engine failed (\`sandbox_failed\`, \`crashed\`, \`timeout\`) and its \`code run failed\` log line, a slow sandbox start (\`slowStart\`), or many failed or refused calls.
- **The recorder itself:** if \`overhead\` shows more than about 1% of one core or a few MB an hour, that is a finding too.

## Severity

- **high:** a crash, data at risk, memory growing without bound, the app or engine stalling for seconds, an error on every call.
- **medium:** a slow leak, a budget broken often, repeated errors that degrade a feature, a governor decision that cost you work.
- **low:** noise, rare slow calls, cosmetic log spam.

## Where to look in the code

Name the area that most likely holds the fix. In a Strukt checkout, check the path exists and name the file.

| Area | Paths |
| --- | --- |
| Engine loop, housekeeping jobs, startup | \`apps/daemon/src/daemon.ts\`, \`apps/daemon/src/engine/\` |
| Procedures (by path, \`spaces.list\` → \`spaces\`) | \`packages/api/src/router.ts\` and the service it calls in \`packages/core/src/\` |
| Governor: levels, freezing, editors asleep | \`packages/governor/src/runtime.ts\`, \`apps/daemon/src/governor.ts\` |
| Agent sessions and turns | \`packages/core/src/ai/\`, \`packages/provider-claude/src/\` |
| MCP servers and API sources | \`packages/provider-mcp/src/\` |
| Code mode: runs, the sandbox, run_code | \`packages/provider-mcp/src/code/\`, the \`ai.codeMode\` wiring in \`apps/daemon/src/daemon.ts\` |
| Dashboards refresh | \`packages/core/src/dashboards/\`, \`apps/daemon/src/dashboards.ts\` |
| Editor server, editor frames, switches | \`packages/editor/src/\`, \`apps/ui/src/editor/\` |
| The window: long tasks, DOM, listeners | \`apps/ui/src/\` (the screen that was open, from the activity) |
| App processes, IPC | \`apps/desktop/src/\` |
| Logs by \`part\` | \`spaces\`, \`governor\`, \`editor\`, \`dashboards\`, \`run\`: the matching file in \`apps/daemon/src/\` |

## The findings file

\`\`\`markdown
# Strukt diagnostics findings

Read up to: <ISO time of the summary's \`to\`>
Recording: on since <time>, <size>, overhead <cpu share>
Last run: <ISO time>

## Open

### F-001 <short title>

- Severity: high | medium | low
- First seen: <time>, last seen: <time>, seen in <n> runs
- Evidence: <numbers with their times, for example "engine heap 61 → 118 MB over 6 h, +9.5 MB/h">
- Log lines: <the example line, verbatim, with its count>
- What was happening: <activity at the time>
- Look at: <area and file>
- Suggested fix: <one or two sentences>

## Watching

<things that may become a finding, one line each>

## Resolved

<id, title, when it stopped showing>
\`\`\`
`;

/**
 * The session folder's Claude Code settings: the three read commands run without asking, and
 * Strukt's own files stay out of reach, so the session reads through `strukt` only. An
 * interactive session reads them once you trust the folder. `claude -p` doesn't, so the one-run
 * command passes the same tools (`DIAGNOSTICS_ALLOWED_TOOLS`).
 */
export const DIAGNOSTICS_SESSION_SETTINGS = {
  permissions: {
    allow: [...DIAGNOSTICS_ALLOWED_TOOLS],
    deny: [
      'Read(./samples/**)',
      'Read(../strukt.db*)',
      'Read(../logs/**)',
      'Read(../config.json)',
      'Read(../daemon.json)',
    ],
  },
  model: DIAGNOSTICS_MODEL,
} as const;
