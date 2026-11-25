<p align="center">
  <img src="packages/brand/app-icon.svg" width="112" height="112" alt="Strukt app icon">
</p>

<h1 align="center">Strukt</h1>

<p align="center">
  <b>The only Strukt your code needs.</b><br>
  A macOS code editor for running all your AI coding tasks at once, each in its own space, without freezing your Mac.
</p>

<p align="center">
  <img alt="Status: alpha" src="https://img.shields.io/badge/status-alpha-F0B43C?style=flat-square&labelColor=17191C">
  <img alt="Platform: macOS" src="https://img.shields.io/badge/platform-macOS-F1EFE9?style=flat-square&labelColor=17191C">
  <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-F1EFE9?style=flat-square&labelColor=17191C">
</p>

<p align="center">
  <img src="apps/site/public/shots/editor.webp" alt="Strukt in a space: the file explorer, pricing.tsx in the editor, the Claude panel with a reviewer's request for changes, and a status bar showing free memory and work slots." width="100%">
</p>

> [!NOTE]
> Strukt is an **early alpha** for Apple silicon Macs. Expect rough edges. The screenshot above is the app running its demo workspace. There are no downloads yet, so run it from source (below).

## Why

AI agents can work on many things at once. Your setup usually can't: branches collide, dev servers fight over ports, terminals and chats pile up, and with a few agents plus their test runs the Mac starts to swap and freeze.

Strukt gives each piece of work its own space and paces everything by what your Mac can actually handle, so you can keep starting work without keeping it all in your head.

## What it does

### A space for every task

Each task runs on its own branch in its own git worktree, with its own ports, env, terminals, editor state and AI session. You don't need a ticket. Jump between spaces with <kbd>⌘</kbd> <kbd>K</kbd>.

### Nothing freezes

Queue as much as you like. The engine starts the next task when there is memory for it, puts idle editors to sleep and pauses heavy jobs before your Mac starts swapping, then resumes them.

<img src="apps/site/public/shots/activity.webp" alt="Activity: free memory, swap, work slots, the engine and today's Claude cost, and a live flow from the engine through each space to the services it calls." width="100%">

### Home: it asks first, then acts

One long conversation that knows every project and space. Ask what needs you, or start new work in a sentence. It shows what it found and what it will do, and waits for your yes.

### Work and Code Review

**Work** is your queue: write a brief (what to build, in your words, no ticket needed) and it starts as a space when there is room. Connect Linear or GitHub and the items assigned to you sit beside your briefs. Spaces you start by hand open right away. **Code Review** lists the pull requests waiting for you, with Claude's findings (file, line, severity) ready before you open them. Marking a PR ready, approving and merging are always yours.

<table>
  <tr>
    <td width="50%"><img src="apps/site/public/shots/work.webp" alt="The Work board: Todo, Queued, In progress, In review and Done."></td>
    <td width="50%"><img src="apps/site/public/shots/review.webp" alt="Code Review: a pull request with findings and Approve, Request changes and Comment."></td>
  </tr>
</table>

### Still your editor

It's built on the open-source VS Code workbench, served by a local VSCodium server: split editors, diffs, the terminal, your theme and keybindings, and extensions from Open VSX.

**Also:** every feature is optional, so you can turn off what you don't use. Each space can open with the editor or the AI as its main view. Long AI sessions split into chapters so they stay focused. You set skills and MCP servers per project and see usage and cost for each space. Several AI agents, trackers and code hosts can work side by side.

**Privacy:** no account, no telemetry. API keys stay in the macOS Keychain.

## Status

|         |                                                                                                                |
| ------- | -------------------------------------------------------------------------------------------------------------- |
| Version | 0.1.0-alpha. Needs a Mac with Apple silicon and macOS 13.5 or later.                                           |
| Plan    | The [build plan](docs/plan/strukt-build-plan.html) covers the architecture, the subsystems and every delivery. |
| Next    | The [roadmap](docs/roadmap.md) lists what isn't built yet.                                                     |
| Design  | The app is the design reference, built from [`@strukt/ui-kit`](packages/ui-kit). See [DESIGN.md](DESIGN.md).   |

## Repository

```
apps/
  desktop/       the Electron app
  ui/            the window's React screens
  daemon/        the background engine
  cli/, tui/     the strukt command and its terminal dashboard
  editor-frame/  the VS Code workbench inside a space
  site/          the landing page (Astro)
packages/        the engine's services, providers, the UI kit and shared code
docs/
  plan/          the build plan
  decisions/     architecture decision records
  user/          the user guide
```

[AGENTS.md](AGENTS.md) has the full map.

[ADR 0001](docs/decisions/0001-monorepo.md) explains how the app and the site build and ship from one repo.

## Development

Requires Node 26 (LTS) and pnpm 12.

```bash
pnpm install
pnpm dev                          # the desktop app, with hot reload
pnpm lint && pnpm typecheck && pnpm test
pnpm --filter @strukt/site dev    # the landing page at http://localhost:4200
```

`STRUKT_DEMO=1 pnpm dev` opens the app on its demo workspace.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) and the [original-work rules](docs/original-work.md). AI coding agents start with [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE)
