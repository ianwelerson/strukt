# @strukt/daemon

Strukt for Mac's background engine. One process per data folder, started detached by the app or the CLI,
so quitting the app leaves your work running.

## Run it

```bash
pnpm strukt daemon start      # start it (detached) if it isn't running
pnpm strukt status            # pid, version, uptime, live connections
pnpm strukt queue list        # any command starts the daemon when needed
pnpm strukt events watch      # live events; --after-seq 0 replays from the start
pnpm strukt daemon stop
```

`STRUKT_HOME=/some/folder` points everything at another data folder (tests use temp folders).
Keep it short: the socket path must stay under 104 characters on macOS.

To run the process in the foreground while developing:
`STRUKT_HOME=… node --import tsx apps/daemon/src/main.ts`.

## Files in the data folder

Default `~/Library/Application Support/strukt` (mode 0700):

| File                   | What                                                                  |
| ---------------------- | --------------------------------------------------------------------- |
| `config.json`          | Optional boot config (zod schema in `@strukt/shared`; all defaults)   |
| `strukt.db`            | SQLite in WAL mode: domain tables, the event log, FTS5 search         |
| `daemon.sock`          | The API socket, mode 0600                                             |
| `daemon.json`          | pid, socket and the per-start token (0600); removed on a clean stop   |
| `daemon.lock`          | Single-instance lock (a kernel `flock` on macOS) with the owner's pid |
| `governor-frozen.json` | Tool runs the governor paused, so a crash can't leave them paused     |
| `logs/daemon.log`      | pino JSON log; secrets and URL query strings are redacted             |
| `logs/daemon.out`      | stdout/stderr of the detached process (startup crashes land here)     |

`config.json` example:

```json
{ "daemon": { "idleShutdownMinutes": 10, "logLevel": "info" }, "engine": { "tickMs": 1000 } }
```

## How it fits together

- **Start** (`ensureDaemon` in `@strukt/api`): connects if `daemon.json` points at a daemon that
  answers; otherwise spawns `src/main.ts` detached (its own process group, stdio to
  `logs/daemon.out`) and waits until it answers. A packaged app runs it with the engine helper
  (`Contents/Frameworks/Strukt Engine.app`, pinned Node, ADR 0024), kept from `NODE_OPTIONS`;
  from Electron without the helper it runs Electron as Node (`ELECTRON_RUN_AS_NODE=1`).
  TypeScript entries (development) run through tsx; a packaged app
  runs the bundle in `Contents/Resources/runtime` (built by `apps/desktop/scripts/build-runtime.mjs`:
  `dist/daemon.mjs` with the third-party packages it imports, the migrations and the native addon
  next to it).
- **Start, waiting:** `probeDaemon` tells a daemon that is up, busy (alive with its socket, slow
  to answer), starting (a live lock holder, no socket yet) or gone (no runtime file, a dead pid, a
  refused socket). `ensureDaemon` starts one only when it is gone, and waits for a busy or
  starting one (up to 2 minutes) instead of a fixed deadline.
- **Single instance:** a running daemon that answers wins; otherwise the lock. On macOS it is a
  kernel lock taken atomically with `open(O_EXLOCK)` on `daemon.lock`: only one process holds
  it, it goes with the process however it ends, and no child inherits it. Elsewhere (CI) it is a
  file linked into place with the pid, and a stale one (a dead pid, or one never answering after
  15 s) is taken over under a `daemon.lock.takeover` guard so two starts can't both take it. A
  second process exits with code 3 without touching the socket.
- **Clients follow restarts:** the app and the TUI use `createEngineLink`: when the event stream
  ends, or a call is refused or gets a 401 (a new token), they look for the engine that runs now,
  move to it and subscribe again.
- **API:** tRPC over the Unix socket, HTTP for calls and a WebSocket for subscriptions. Every
  request and upgrade needs `Authorization: Bearer <token>`; the token is new on every start.
- **Engine:** a 1 s tick running isolated steps (stop check, sample memory every 5 s, govern
  memory, admit one queued item, keep awake, housekeeping, idle check). A step that throws is logged;
  one that hangs past `engine.stepTimeoutMs` is skipped until it finishes.
- **Memory governor** (`src/governor.ts`, logic in `@strukt/governor`): reads memory and every
  space's processes (found by the `STRUKT_SPACE_ID` marker agents carry), keeps a day of samples,
  starts queued work only when admission allows (cooldown, one setup at a time, slots, per-project
  caps, 45% free), freezes the heaviest tool run with SIGSTOP at critical, kills frozen runs after
  20 s of emergency and resumes after 10 s of OK, interrupts the newest turn of the heaviest space at critical when more
  than one runs, puts idle editors to sleep (`governor.editors` event) and holds a keep-awake
  power assertion while a turn runs. Housekeeping adds `hung commands` (60 s), `stray processes` (15 s,
  only spaces you archived) and `memory samples` (1 h, 24 h retention). It signals only
  processes that still carry one of this daemon's space ids and no protected `STRUKT_PROCESS`
  marker (editor server, MCP servers, terminals); the agent itself is never touched. Spaces you
  start yourself skip all of it (ADR 0002); under pressure the answer carries a `memoryNote`.
  Frozen groups are written to `governor-frozen.json` as they change. At start the governor
  resumes them, and any stopped process in a space's tool, server or stray group, so a crash
  never leaves work paused (`governor.recovered`).
- **Housekeeping:** jobs with their own intervals, slowed ×6 after 15 minutes without activity in a
  window (`presence.active`); a refresh runs one at once. Registered: `environment branches`
  (30 min) finds long-lived environment branches that were merged or deleted and asks once, in
  the inbox, whether to remove or keep the environment (from refs already fetched).
- **Spaces:** `spaces.create` records the space as setting up and returns at once (ADR 0002); the
  daemon then makes the worktree under `<home>/spaces`, clones `node_modules` with APFS
  `clonefile` when the lockfile matches (or runs the setup command in `/bin/sh`, 20 min limit),
  copies listed files with the space's ports and writes `.strukt/`. It ends ready (then the first
  prompt) or blocked with the error; `spaces.retry` runs it again. `spaces.archive` saves
  uncommitted work as a checkpoint ref (notes under `<home>/spaces/.archived`), keeps the branch,
  removes the folder and frees the ports; `spaces.restore` brings it all back with new ports.
- **Idle shutdown:** after `daemon.idleShutdownMinutes` with nothing queued, working or waiting,
  no open subscription and no calls. `0` never stops.
- **AI sessions:** the daemon owns every space's agent session (`core.ai.runtime`), so a turn
  keeps running when the app quits and the panel catches up from the transcript. A running turn
  counts as active work for the idle shutdown. Providers come from `src/providers.ts`: Claude
  with `ANTHROPIC_API_KEY` from the daemon's environment (or Bedrock and Vertex from
  `CLAUDE_CODE_USE_BEDROCK` / `CLAUDE_CODE_USE_VERTEX`) until the app hands over Keychain secrets,
  or the scripted fake with `STRUKT_FAKE_AGENT=1`, which spends no tokens.
- **Stops and crashes:** a clean stop pauses working spaces and records `daemon.stopped`. If the
  last record is `daemon.started` (the process died), the next start pauses working spaces and
  records `daemon.recovered` with their ids; `spaces.welcomeBack` lists them until you answer
  (`spaces.answerWelcomeBack`: continue all or keep paused). Sessions are closed on
  stop; a turn that was running is recorded as interrupted (also after a crash).

## Tests

`pnpm exec vitest run apps/daemon`: the lifecycle tests start real daemons in temp folders
(outlives its parent, state across restarts, token checks, SIGKILL recovery, idle exit, Electron's
Node); the engine tests use fake timers.
