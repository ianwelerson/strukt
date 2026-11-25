# 0053: The space's terminal is the editor's

Status: accepted on 13 November 2026 (R3-4). Decisions 1 to 4 replaced by ADR 0064 on 19 November 2026: terminals now run in the engine and show in a dock in every view. Decision 5 stays. The owner expected a terminal in every space. The editor's integrated terminal already ran in the space's folder, but it was only reachable inside the editor's panel, lacked the space's port and markers, and ended 30 seconds after its editor went to sleep.

## Decision

1. **One terminal, the editor's.** A space's terminal is the workbench's integrated terminal on the editor server (its terminal host and its pty), not a second terminal built into the app. It runs as you, outside the agent's sandbox, in the space's folder on its branch, with the editor's theme. Several terminals show as tabs beside the panel.
2. **The space's environment.** `editor.open` returns the space's terminal environment (`PORT` from its port block, `STRUKT_SPACE_ID`, `STRUKT_PROCESS=terminal`). The frame sets it through the workbench's terminal environment service, as an extension's environment would, before any terminal starts. Workbench terminal settings are not used: setting them as the workbench started stalled it.
3. **Easy to reach.** The space header has a Terminal button and the View menu has Terminal in the space (`⌃⌘T`), in both modes. From AI mode the space switches to its editor. A terminal starts when none runs. With the editor off for a project there is no terminal.
4. **Yours until the space ends.** Terminals keep running through space switches. A sleeping editor's terminals wait up to 8 hours for it to wake (a patch to the editor server's terminal host, apart from the 30-second grace that frees extension hosts). While a terminal runs, the editor server skips its idle stop. Archiving a space stops its terminals (hang-up, then a kill after 2 seconds) and its run command. The governor counts terminals toward their space and never freezes them.
5. **Marked when heavy (14 November 2026).** The owner kept the 8-hour grace and asked for a sign when a terminal uses too much memory. The governor reads it from its own samples, nothing else is measured: a space's terminal groups (the shells' processes that carry the space's markers, such as a dev server, and everything under them) add up to its terminal memory. The editor server is one for all spaces and counts as Strukt's. A space is marked once its terminals use more than a share of the Mac's memory for two samples in a row, and stays marked until they use under 80% of it for two samples. The share is 10% (1.6 GB on 16 GB, 3.2 GB on 32 GB), 4% while memory is tight or worse, never under 256 MB, all in Settings › Memory › Terminals. The mark shows in the space's sidebar row, the status bar's memory item and the Processes section of its details, which lists the heaviest processes with **Open terminal** and **Stop terminals** (the same stop as archiving, after a confirm). The engine records `governor.terminals_heavy` once per mark for Activity. No macOS notification: Strukt sends none for memory either.
6. **Found by folder, too.** macOS hides the environment of its own programs (`/bin/zsh`) from other processes. The engine finds a space's terminals as the terminal host's shells whose folder is in the space's, or that run something carrying the space's marker.

## Why

- The workbench terminal already has tabs, splits, links, search and shell integration, and its pty runs in the editor server Strukt already supervises. A second terminal would add a native dependency and a second look.
- Terminals are the user's own work, like the Run panel: they should not end because an editor slept or the window was closed for a while.

## Not decided here

- A terminal in AI mode without the editor (an app-drawn panel) and a terminal for projects with the editor off.
- Shells whose environment macOS hides (`/bin/zsh`) count toward the editor server, not the space, unless something they run carries the markers. A heavy program from macOS itself in a terminal (`/usr/bin/python3`) isn't counted toward its space.
- Loading a space's `.env` values into the terminal's environment. The files are in the folder with the space's ports already written in.
