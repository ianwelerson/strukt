# 0064: The space's terminal is a dock beside the chat

Status: accepted on 19 November 2026. Replaces the editor terminal of ADR 0053 (decisions 1 to 4). Its heavy-terminals mark (decision 5) stays.

## Context

The owner uses a space's terminal to do things by hand on the space's branch: start a dev server, run an install, try a command. Opening it must not mean leaving the chat. Under ADR 0053 the terminal was the editor's integrated terminal, so **Terminal** switched an AI-mode space to its editor, a project with the editor off had no terminal, and the editor had to be running for a terminal to exist.

## Decision

1. **The engine runs the terminals.** Each one is your login shell in a pseudo-terminal (node-pty, Node-API prebuilds, so the same build loads in the engine's Node and in Electron). It runs as you, outside the agent's sandbox, in the space's folder on its branch. Its environment is your login shell's variables, minus the engine's own (Electron's, Node's, one window's), with the space's `PORT` and markers (`STRUKT_SPACE_ID`, `STRUKT_PROCESS=terminal`) and `TERM=xterm-256color`. The package ships its spawn-helper without the execute bit, so the engine sets it on load.
2. **A dock in every view.** The window draws terminals with xterm, in the theme's colors, in a dock at the bottom of the space under Overview, AI and Editor alike. **Terminal** in the header and ⌃⌘T show or hide it. An open dock with no terminal starts one. **+** adds more, as tabs, up to 12 per space. Drag its top edge to size it. Hiding it stops nothing.
3. **Output is a stream from an offset.** `terminals.attach` sends the output the engine kept (the last 512 KB) from the offset asked for, then each new chunk, then the end. A window that reopens, or a dock shown again, replays what it missed. Typing and resizing are writes (`terminals.write`, `terminals.resize`). None of these is for Home or agents (tier `never`).
4. **Closing asks when something runs.** The engine reports the program in each terminal's foreground. Closing a tab with one running (a dev server) asks first and names it, since closing hangs it up and kills what is left after 2 seconds. An idle terminal closes at once. When the last one ends, the dock goes away.
5. **One set of terminals per space.** The editor's terminal commands (⌃`, Terminal › New Terminal, Toggle Terminal and the rest) open the dock instead, and the editor panel's Terminal tab is hidden. Take over runs the agent's session in a dock terminal. The editor's terminal service stays, so tasks and debugging still run.
6. **Yours until the space ends.** Terminals keep running when you switch spaces or close the window. Archiving a space or Stop terminals closes them (and any terminal an editor started before this change). They end when the engine stops.
7. **The governor knows them by pid.** macOS hides the environment of its own programs, such as `/bin/zsh`, so the engine hands the governor each shell's pid with its space. What runs in them counts toward the space as its terminals and is never paused. The heavy-terminals mark of ADR 0053 works as before.

## Why

- Running commands by hand while the AI works is the point of a terminal in a space. A dock keeps both on screen.
- A terminal that needs the editor costs an editor server's memory in AI mode and leaves editor-off projects without one.
- One set of terminals avoids two places to look for a running dev server.

## Not decided here

- Restoring terminals after the engine restarts. They end with it.
- Background jobs started with `&` don't count as running for the close confirm. Only the foreground program does.
- Tasks and the debugger still show their output in the editor's own terminal panel.
