<p align="center">
  <img src="packages/brand/app-icon.svg" width="112" height="112" alt="Strukt app icon">
</p>

<h1 align="center">Strukt</h1>

<p align="center">
  <b>The only Strukt your code needs.</b><br>
  A macOS code editor for running all your AI coding tasks at once, each in its own space, without freezing your Mac.
</p>

<p align="center">
  <img alt="Status: coming soon" src="https://img.shields.io/badge/status-coming%20soon-F0B43C?style=flat-square&labelColor=17191C">
  <img alt="Platform: macOS" src="https://img.shields.io/badge/platform-macOS-F1EFE9?style=flat-square&labelColor=17191C">
  <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-F1EFE9?style=flat-square&labelColor=17191C">
</p>

<p align="center">
  <img src="apps/site/public/shots/editor.webp" alt="Strukt in a space: the file explorer, pricing.tsx in the editor, the Claude panel with a reviewer's request for changes, and a status bar showing free memory and work slots." width="100%">
</p>

> [!NOTE]
> Strukt is being designed in the open and is **not usable yet**. The screenshot above is the app running its demo workspace. The build starts at delivery D0 of the [build plan](docs/plan/strukt-build-plan.html).

## Why

AI agents can work on many things at once. Your setup usually can't: branches collide, dev servers fight over ports, terminals and chats pile up, and with a few agents plus their test runs the Mac starts to swap and freeze.

Strukt gives each piece of work its own space and paces everything by what your Mac can actually handle, so you can keep starting work without keeping it all in your head.

## What it will do

### A space for every task

Each task runs on its own branch in its own git worktree, with its own ports, env, terminals, editor state and AI session. You don't need a ticket. Jump between spaces with <kbd>⌘</kbd> <kbd>K</kbd>.

### Nothing freezes

Queue as much as you like. The engine starts the next task when there is memory for it, puts idle editors to sleep and pauses heavy jobs before your Mac starts swapping, then resumes them.

<img src="apps/site/public/shots/activity.webp" alt="Activity: free memory, swap, work slots, the engine and today's Claude cost, and a live flow from the engine through each space to the services it calls." width="100%">

### Home: it asks first, then acts

One long conversation that knows every project and space. Ask what needs you, or start new work in a sentence. It shows what it found and what it will do, and waits for your yes.

### Work and Code Review

**Work** is your queue: write a brief (what to build, in your words, no ticket needed) and it starts as a space when there is room. Connect Linear or GitHub and the items assigned to you line up next to your briefs. Spaces you start by hand open right away. **Code Review** lists the pull requests waiting for you, with Claude's findings (file, line, severity) ready before you open them. Marking a PR ready, approving and merging are always yours.

<table>
  <tr>
    <td width="50%"><img src="apps/site/public/shots/work.webp" alt="The Work board: Todo, Up next, In progress, In review and Done."></td>
    <td width="50%"><img src="apps/site/public/shots/review.webp" alt="Code Review: a pull request with findings and Approve, Request changes and Comment."></td>
  </tr>
</table>

### Still your editor

It's built on the open-source VS Code workbench, served by a local VSCodium server: split editors, diffs, the terminal, your theme and keybindings, and extensions from Open VSX.

**Also:** every feature is optional, so you can turn off what you don't use. Each space can open with the editor or the AI as its main view. Long AI sessions split into chapters so they stay focused. You set skills and MCP servers per project and see usage and cost for each space. Several AI agents, trackers and code hosts can work side by side.

**Privacy:** no account, no telemetry. API keys stay in the macOS Keychain.

## Status

|          |                                                                                                                 |
| -------- | --------------------------------------------------------------------------------------------------------------- |
| Planning | Done. The [build plan](docs/plan/strukt-build-plan.html) covers architecture, subsystems and deliveries D0–D18. |
| Design   | The app is the design reference, built from [`@strukt/ui-kit`](packages/ui-kit).                                |
| Build    | Next up: **D0**, the workspace and app skeleton.                                                                |
| Release  | Coming soon to macOS.                                                                                           |

## Repository

```
apps/
  desktop/   the Electron app (scaffolded in D0)
  site/      the landing page (Astro)
packages/
  brand/     logo, mark and app icon
docs/
  plan/      the build plan
  decisions/ architecture decision records
```

[ADR 0001](docs/decisions/0001-monorepo.md) explains how the app and the site build and ship from one repo.

## Development

Requires Node 26 (LTS) and pnpm 12.

```bash
pnpm install
pnpm dev                          # the desktop app, with hot reload
pnpm --filter @strukt/site dev    # the landing page at http://localhost:4200
```

## Contributing

Strukt is early, and the plan is the place to start. Read [CONTRIBUTING.md](CONTRIBUTING.md) and the [clean-room rules](docs/clean-room.md). AI coding agents start with [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE)
