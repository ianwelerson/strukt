# Troubleshooting

## Where the logs are

- **Activity › Logs** shows the engine's log, filterable by level and text. **Settings › Advanced › Show logs** opens it.
- On disk: `~/Library/Application Support/strukt/logs/daemon.log`. Secrets are redacted before anything is written.
- From the terminal: `strukt activity logs --level error`, or `strukt events watch` to see what happens as it happens.
- **Activity › Runs** has the output of setup runs, local checks and CI.

## Updates

**Settings › Advanced › Updates** shows where updates stand. Strukt looks 30 seconds after it opens and every 4 hours, or now with **Check now**. It only moves to a newer version, never back.

**It says "Download the update" instead of "Restart to update".** A test build installs its own update only when it can replace itself. The line under Updates says why it can't:

- **Strukt runs from the disk image.** Drag Strukt to Applications, eject the disk image and open it from Applications.
- **macOS runs this copy from a temporary folder.** macOS does this to an app opened from where it was downloaded. Move Strukt to Applications and open it from there.
- **Strukt can't write to the folder it is in.** Move it to Applications, or a folder your user can write.
- **The download failed a check**, or **it couldn't replace this copy.** The running version stays as it was. Try **Check now** later, or choose **Download the update**, quit Strukt and replace the app by hand.

**Download the update** opens the newest build for your Mac in the browser.

## The engine (daemon)

Strukt's engine is a background daemon. It keeps running when you close the window, so queued work carries on. Its state is in the status bar: **Engine running** when it's connected, and **Connecting** while the app finds it again after a restart. The app never shows made-up data. When it can't reach the engine, the window shows **Engine not running** with what went wrong, where the engine's log is, and **Retry**. It keeps watching and fills in by itself once the engine answers.

```sh
strukt status         # running or not, its version, uptime and heartbeat
strukt daemon start   # start it if it isn't running
strukt daemon stop    # stop it cleanly, queued work waits
```

Any other command starts the daemon when it isn't running, and says so on stderr with the data folder and the secret store it uses. `strukt status` names both too: the macOS Keychain under the service `Strukt` for the usual data folder, or under a service of its own (`Strukt (…)`) for any other `STRUKT_HOME`. `STRUKT_SECRETS=memory` keeps an engine's secrets in memory only. `strukt status` exits with code 3 when no daemon runs. `strukt doctor` checks what Strukt needs on this Mac. **Settings › Advanced** also shows the daemon's status and version, and **Restart the engine** stops it and starts it again. With work running it asks first: restarting stops running turns and pauses working spaces. When the engine is another version than the app (after an update, or a build replaced by hand), the app restarts it the same way: at once when nothing runs, after asking otherwise. The `strukt` command says so too and suggests `strukt daemon stop`.

The app starts the engine itself when none is running: the one inside the app, or the source under `pnpm dev`. There is one engine per data folder, and only one can run on it at a time. The app, the CLI and the terminal dashboard all connect to it. When the engine restarts (Restart the engine, `strukt daemon stop` and a later command, a crash), the app and the terminal dashboard find the new one by themselves. The dashboard says **Engine disconnected. Reconnecting…** meanwhile. An engine that is busy and slow to answer is waited for, never replaced by a second one.

If the engine crashed while it had paused heavy commands to free memory, the next start resumes them.

If the window keeps showing **Engine not running**, the engine didn't start:

- Look at `logs/daemon.out` in the data folder: a startup crash lands there.
- Run `strukt daemon stop` (or quit the app and end any `Strukt Engine` process left in Activity Monitor), then open Strukt again. The engine runs as its own program, Strukt Engine, inside the app.

After a restart, spaces that were working are paused, and the window asks whether to resume them all or leave them paused.

From a source checkout, run these as `pnpm strukt …`.

## Common problems

**macOS won't open Strukt.** Test builds aren't signed yet. Allow it once in **System Settings › Privacy & Security** with **Open Anyway**. See [Getting started](getting-started.md#install-a-test-build).

**The AI provider step says the key doesn't work.** Anthropic said the key is wrong. Check that it's an API key from the Anthropic Console. A key Strukt couldn't check (offline, Anthropic busy) is saved anyway, and the first chat checks it. **Settings › Setup and health** shows whether an AI provider is ready.

**Strukt says your Keychain is locked, or that macOS didn't let it use the Keychain.** Strukt reads keys and tokens from your login Keychain each time it needs them. Unlock it in **Keychain Access**, or allow access when macOS asks, then check again. Strukt shows this instead of asking for a key you already saved. A key that says it was saved only in part needs connecting again.

**After updating to a version with MCP secrets kept off the command line, sign in to your MCP servers again.** Earlier versions handed an agent's MCP servers their secrets on its command line, where other programs on the Mac could read them. For each MCP server that signs in through the browser, sign in again from its card in **Settings › Connections** (or the project's Connections tab). That renews a token that may have been seen. To end the old token at once, first remove Strukt's access in the service's own settings. For a server with a key or token you pasted, make a new one at the service and replace it.

**A test data folder (`STRUKT_HOME`) has no keys.** Each data folder other than the usual one keeps its secrets under its own Keychain service, so it never reads or replaces yours. Add the keys it needs in that folder's engine, or set `STRUKT_SECRETS=memory`. A dev preview starts with no keys for the same reason.

**Spaces' chat can't sign in to Claude, or Connect Claude doesn't finish.** Connect Claude runs `claude setup-token` in a terminal of its own and reads the sign-in page and the token from it. If that doesn't finish, choose **Finish in Terminal** in the Spaces row. Terminal runs `claude setup-token`. Approve in your browser, then paste the token Terminal prints in the row. Setup goes on without it, and a space's chat offers it again.

**A chat says your Claude CLI is too old or not supported yet.** Strukt drives your `claude` only when its version is the one Strukt was built with or later. Run `claude update` in Terminal and send the message again. Or choose **Connect Claude…** under the message (setup has it too, from **Settings › Setup and health**): chats then run Strukt's own copy of Claude Code, whatever version your `claude` is.

**Strukt says the GitHub CLI isn't signed in, or a tool isn't installed, but it works in your terminal.** The engine uses your login shell's PATH, read when it starts. A slow shell profile doesn't hold it up: it starts with the usual tool folders (Homebrew, `~/.local/bin`, nvm, fnm, asdf) and takes your PATH once the shell answers. An engine started by an older version may still have macOS's bare PATH: **Settings › Advanced › Restart the engine** starts it again with yours.

**Setup says macOS keeps Strukt out of your code folder.** Folders like Documents, Desktop and Downloads need your OK. Allow Strukt in **System Settings › Privacy & Security › Files and Folders** (or **Full Disk Access**), then pick the folder again.

**Screen Recording has no Strukt in the list.** Use **Open System Settings** from Strukt's Requirements: it asks macOS first, which adds Strukt to the list. After turning it on, quit and reopen Strukt.

**A space says Setup failed.** Only that space is blocked. Its header shows the error. Fix the cause (often the project's setup command) and click **Retry setup**.

**A space says Check the branch.** Its branch changes files only you may change (editor settings, agent settings or rules). Its Overview lists them. Click **Show changes**, read them, then **Open anyway**, or remove the space. Strukt opens that commit only and asks again if the branch moves.

**A space says Check before opening.** Its branch has commits that change files only you may change: editor tasks and settings, agent settings and hooks, MCP servers or Strukt's rules. Those act outside the agent's sandbox once the space opens. Click **Show changes**, read them, then **Open anyway**. That opens the commit you checked. If the branch moves, Strukt asks again.

**The editor says it couldn't download the editor server.** Release builds ship it, so this happens only in a build without it. The message names the file to download and the folder to put it in (`editor/archives` in Strukt's data folder). Download it on any connection, put it there and open the editor again. Strukt checks the file's checksum before it installs it.

**A space's ports changed.** Spaces made by older versions had ports from 56000 up, where macOS hands out ports for its own connections. When the engine starts, each of those spaces that isn't running anything moves to a free block below 49152, and the port values in its env files move with it. A space with a dev server running keeps its ports until it is restored from the archive.

**An agent's command fails with Operation not permitted.** The sandbox blocked it. The timeline says which path and what to do. Package-manager caches (npm, pnpm, yarn, bun, Go, Cargo, Gradle, Maven, pip) already point at a folder Strukt owns. For Xcode, build with `-derivedDataPath build/DerivedData`. Private registries work without their tokens. Turbo's cache goes to the space's `.turbo/cache`. A warning that `~/.npmrc` can't be read means it holds a token, and it changes nothing. See `docs/security/tool-caches.md` in the repo.

**Git hooks don't run in a space.** The space's details say "Git hooks won't run in this space" with the folder it is missing (like `.husky/_`). Choose **Set up hooks** to copy it from the main checkout. Settings › Setup and health lists every space with the problem. When the main checkout doesn't have it either, run the project's setup (like `pnpm install`) in the main checkout or the space terminal, then check again. New spaces run the project's `prepare` script after copying dependencies, so this mostly affects spaces made before.

**An agent says it can't push.** `git push` never runs in a space. The agent calls its `push_branch` tool, which runs the project's checks through Strukt and asks you in Needs you. Checks it ran in its own shell don't count. A project with no checks command leaves the push to you.

**An agent says it can't open a PR.** gh has no sign-in in a space. The agent pushes with `push_branch`, then calls `open_draft_pr` with a title and description. You answer the **Open a draft PR?** card in Needs you. It says "Call push_branch first" when the branch isn't pushed at its last commit. With **Open a draft PR when done** off for the space, it tells you instead.

**Work doesn't start.** Queued work starts only while a slot is free and memory has room (40% free by default). Check **Run at once** on Work or Activity, and whether the queue is paused. Spaces you start yourself start anyway. With **Pace work by memory** off, memory doesn't count, but spaces waiting for a slot go first. Activity's **Work slots** lists them in line order.

**A space says "Waiting for a work slot".** Pace work by memory is off and every work slot is in use. It starts by itself when one frees, priority spaces first. Send now starts it anyway, or raise the slots in **Run at once**.

**The Mac is slow and Strukt doesn't step in.** Check **Settings › Memory › Pace work by memory**. Off, Strukt only watches memory. The note at the top of the window says so when memory is low, and **Turn pacing back on** turns it on again.

**A turn was interrupted.** Memory went critical, so a turn stopped: the newest one in the space using the most memory. Its session was kept. It continues when memory recovers. Activity's memory timeline shows what happened.

**Nothing reaches the code host.** You may be offline. The status bar says **Offline**, and pushes, PRs and comments wait in the Outbox until you send them. Or low-bandwidth mode is on.

**Strukt says you're offline but you aren't.** The connection check goes through your proxy when `HTTPS_PROXY` or `HTTP_PROXY` is set in the environment the engine starts with. Some networks block the check's address: set your own in **Settings › Travel › Address to check**. A message that waits for the connection has **Send anyway**, and any call that gets through counts as being online.

**An MCP server says Not answering or Needs a new token.** Check it from its card, or sign in again. A server from the repo that changed since you confirmed it waits until you confirm it again.

**A dashboard doesn't refresh.** Its calls need your confirm on this Mac, and only read-only tools refresh. Each widget says why it isn't updating. See [Dashboards](dashboards.md#confirming-a-dashboards-calls).

**Settings look wrong in one space.** A project or the space may set its own value. Rows show a badge saying where the value comes from, and `strukt settings explain --space-id <id>` lists every setting with its source.

## Local diagnostics

To find out how Strukt runs on your Mac over a day of work (memory that keeps growing, slow screens, errors that repeat, the memory governor's choices), let it record and have a Claude session map what it finds. Nothing leaves your Mac, and nothing runs until you turn it on.

**Turn it on** in **Settings › Advanced › Diagnostics** (**Record diagnostics**), or:

```sh
strukt diagnostics start    # or stop
strukt diagnostics status   # what it holds, what it costs, how to run the session
```

While it records, the engine takes a sample every minute (**Sample every**) of:

- memory and CPU of the engine, each space's processes, the editor server, the app and MCP servers
- event loop lag
- how long each command and each MCP, API and model call takes, and how often it fails
- agent turns and their tokens
- the window's long tasks, stalled frames, DOM and listeners, and space switches
- the governor's decisions
- the engine's warnings and errors, counted once per kind of line

It marks when the Mac slept and leaves anything that spanned a sleep out of the timings. A command that fails leaves one line with its name and error code, and a failed MCP call names its server, tool and a short reason. It keeps no keys, prompts, file contents or chat text. Samples go in `diagnostics/samples/` in the data folder, at most 64 MB and 7 days by default, and pause while memory is critical. Recording costs about a millisecond of CPU a sample.

**Read it:**

```sh
strukt diagnostics summary --since 2h          # trends, spikes, errors, slow commands, governor
strukt diagnostics export --since 1d --json > strukt-diagnostics.json   # with the raw samples
```

`--since` and `--until` take `30m`, `2h`, `1d`, a time today like `14:30`, or a date. **Export** in Settings saves the last 24 hours as a file.

**Map it with Claude.** A Claude Code session reads the diagnostics through `strukt` (never the files) every 20 minutes and keeps `diagnostics/findings.md` in the data folder: each finding with its evidence, how serious it is and where in the code a fix would go. It runs on the small model (Haiku) and spends tokens only while you run it. `strukt diagnostics` prints the exact command for your data folder. With the usual one it is:

```sh
cd ~/Library/Application\ Support/strukt/diagnostics
claude --model claude-haiku-5-5 "/loop 20m /strukt-diagnostics"
```

The folder holds the skill and the session's permissions (it may read only through `strukt diagnostics` and edit only `findings.md`). Recording writes them when it starts. The `strukt` command must be on the PATH: link it in **Settings › Advanced › strukt command**. Stop the session with Ctrl-C. From a Strukt checkout, `claude --model claude-haiku-5-5 "/loop 20m /strukt-diagnostics"` uses the repo's copy of the skill.

**One run without questions** (for a cron job or a quick look). `claude -p` doesn't read a folder's settings until you have trusted the folder in an interactive session, so the command passes the allowed tools itself and closes stdin:

```sh
cd ~/Library/Application\ Support/strukt/diagnostics
claude -p "Use the strukt-diagnostics skill once." --model claude-haiku-5-5 \
  --allowedTools "Bash(strukt diagnostics status:*)" "Bash(strukt diagnostics summary:*)" \
  "Bash(strukt diagnostics export:*)" "Read(./findings.md)" "Edit(./findings.md)" < /dev/null
```

The prompt goes before `--allowedTools`, which takes every argument after it. Rules for the Write tool aren't honoured, so the skill edits `findings.md` with Edit. It runs one `strukt` command at a time, since chained commands (`&&`) are refused.

## Starting over

- **Settings › Advanced › Reset settings** puts every app setting back to its default. Projects, spaces, project overrides and keys stay.
- To start completely fresh, quit Strukt, run `strukt daemon stop`, and move `~/Library/Application Support/strukt` somewhere else. The window keeps its own small folder, `~/Library/Application Support/@strukt/desktop`, with its cache and the last version you saw notes for: move it too. Setup opens on the next launch either way. Your keys stay in the Keychain, under **Strukt**, until you delete them in Keychain Access.
- The `STRUKT_HOME` environment variable points Strukt (the app, the daemon and the command line) at another data folder.

## Dev preview mode

For people building Strukt itself: a development build that works with a copy of your data, so you can try a change without touching your real spaces.

1. In your installed Strukt, turn on **Settings › Advanced › Dev preview mode**.
2. Start the development build (`pnpm dev` in a source checkout). It asks your running Strukt to copy your data (the database, config and editor settings, never keys) to `~/Library/Application Support/strukt-preview`, and runs on the copy.
3. The development build is named **Strukt Preview** and shows a badge. Its engine starts no work and its AI providers refuse to start agents, so it never spends tokens or touches your repos' branches.

`STRUKT_PREVIEW=1` starts a development build as a preview without the setting, and `strukt daemon preview-copy` makes the copy by hand. A packaged app never runs as a preview.
