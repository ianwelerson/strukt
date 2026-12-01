<p align="center">
  <img src="packages/brand/app-icon.svg" width="112" height="112" alt="Strukt icon">
</p>

<h1 align="center">Strukt</h1>

<p align="center">
  <b>Give your agents some structure.</b><br>
  Open-source tooling for developers who code with AI agents: a queue that runs tasks when there is room, workflows with phases and gates, and production data next to the code, inside the tools you already use.
</p>

<p align="center">
  <img alt="Status: alpha" src="https://img.shields.io/badge/status-alpha-F0B43C?style=flat-square&labelColor=17191C">
  <img alt="Strukt for Orca: coming soon" src="https://img.shields.io/badge/Strukt%20for%20Orca-coming%20soon-F0B43C?style=flat-square&labelColor=17191C">
  <img alt="Strukt for Mac: in development" src="https://img.shields.io/badge/Strukt%20for%20Mac-in%20development-F1EFE9?style=flat-square&labelColor=17191C">
  <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-F1EFE9?style=flat-square&labelColor=17191C">
</p>

<p align="center">
  <img src="docs/user/orca/images/board-now.png" alt="The Strukt board inside Orca: memory and work slots, workspaces waiting on you and the queue." width="100%">
</p>

> [!NOTE]
> Strukt is an **early alpha**. Strukt for Orca is coming soon, and you can install its plugins from the Strukt catalog today ([Install](docs/user/orca/install.md)). Strukt for Mac is in development, and developers run it from source ([Development](#development)).

## Why

AI agents can work on many things at once. Your setup usually can't: branches collide, dev servers fight over ports, terminals and chats pile up, and with a few agents plus their test runs the machine starts to swap and freeze.

Strukt runs each task on its own branch. Tasks wait their turn in a queue, follow the phases your repo sets and start only when there is memory for them.

## Products

Strukt is one open-source core with more than one place to run it. Every product reads the same `.strukt/` folder in your repo, so a team can mix them.

| Product             | What it is                                                                                      | State                                                                |
| ------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| **Strukt for Orca** | Three plugins that bring Strukt's engine, dashboards and editor into Orca workspaces            | Coming soon                                                          |
| **Strukt Skills**   | Skills for Claude: publish a repo's dashboard as a live artifact that reads your connectors     | Coming soon                                                          |
| **Strukt for Mac**  | The full app: a code editor built on VS Code's workbench where every task runs in its own space | In development, run it from source                                   |
| **Next**            | The core runs through one host layer, so Strukt can live in more of the tools you use           | [Suggest a place](https://github.com/ianwelerson/strukt/discussions) |

### Strukt for Orca

- **Strukt:** the queue with dependencies and sizes, work slots, the memory governor, workflows with phases and requirements, and every Orca workspace by project.
- **Strukt Dashboards:** repo dashboards from MCP servers and HTTP APIs, Strukt's builder, Build and Change with AI, and connections with encrypted secrets.
- **Strukt Editor:** VS Code for the workspace in focus, in an Orca tab, with extensions from Open VSX.

The plugins live in [`plugins/orca/`](plugins/orca). The [Strukt for Orca guide](docs/user/orca/README.md) covers installing and using them.

### Strukt Skills

- **Strukt Dashboards:** publishes a dashboard from `.strukt/dashboards/` as a private Claude artifact. It runs Strukt's own dashboard engine and widgets, reads each source through the viewer's connectors while it's open, and installs as an app in the Claude desktop app.

The skills live in [`skills/`](skills). The [Strukt Skills guide](docs/user/skills/README.md) covers installing and using them.

### Strukt for Mac

- **A space for every task.** Each task runs on its own branch in its own git worktree, with its own ports, env, terminals, editor state and AI session. Jump between spaces with <kbd>⌘</kbd> <kbd>K</kbd>.
- **Your Mac keeps up.** The engine starts the next task when there is memory for it, puts idle editors to sleep and pauses heavy jobs before the Mac starts swapping.
- **Home asks first, then acts.** One long chat that knows every project and space. Ask what needs you, or start new work in a sentence.
- **Work and Code Review.** Write a brief and it starts as a space when there is room. Code Review lists the PRs waiting for you, with findings ready before you open them.
- **Still your editor.** Built on the open-source VS Code workbench, served by a local VSCodium server, with extensions from Open VSX.

<table>
  <tr>
    <td width="50%"><img src="apps/site/public/shots/work.webp" alt="The Work board in the Mac app: Todo, Queued, In progress, In review and Done."></td>
    <td width="50%"><img src="apps/site/public/shots/review.webp" alt="Code Review in the Mac app: a pull request with findings and Approve, Request changes and Comment."></td>
  </tr>
</table>

The [Strukt for Mac guide](docs/user/README.md) covers the app.

## Shared config

Workflows, dashboards and connections are plain files you commit in `.strukt/`. Every product reads them with the same parser, so someone in Orca and someone on the Mac app see the same boards and the same phases. Secrets never go in the folder.

**Privacy:** no account, no telemetry. Merging, marking a PR ready and anything posted are always yours.

## Status

|         |                                                                                                      |
| ------- | ---------------------------------------------------------------------------------------------------- |
| Version | Strukt for Orca 0.1.0. Strukt for Mac 0.1.0-alpha, on Apple silicon with macOS 13.5 or later.        |
| Plan    | The [build plan](docs/plan/strukt-build-plan.html) covers the core, each product and every delivery. |
| Next    | The [roadmap](docs/roadmap.md) lists what comes next, per product.                                   |
| Design  | Every product is built from [`@strukt/ui-kit`](packages/ui-kit). See [DESIGN.md](DESIGN.md).         |

## Repository

```
packages/        the core: engine, queue, workflows, dashboards, providers, UI kit, shared code
plugins/
  orca/          Strukt for Orca: strukt, dashboards, editor and what they share
skills/          Strukt Skills: dashboards and what the skills share
apps/
  desktop/       Strukt for Mac (Electron)
  ui/            the Mac app's React screens
  daemon/        the Mac app's background engine
  cli/, tui/     the strukt command and its terminal dashboard
  editor-frame/  the VS Code workbench inside a space
  site/          strukt.app (Astro)
  docs/          docs.strukt.app (Fumadocs)
docs/
  plan/          the build plan
  decisions/     architecture decision records
  user/          the user guides: the Mac app, orca/ for the plugins and skills/ for the skills
```

[AGENTS.md](AGENTS.md) has the full map.

## Development

Requires Node 26 (LTS) and pnpm 12.

```bash
pnpm install
pnpm dev                          # Strukt for Mac, with hot reload
STRUKT_DEMO=1 pnpm dev            # the same, on sample projects
pnpm orca:build                   # the Orca plugins, into plugins/orca/<plugin>/dist
pnpm orca:test                    # build, test and check each plugin (needs Orca installed)
pnpm skills:build                 # each skill, into skills/<skill>/dist/<skill>
pnpm lint && pnpm typecheck && pnpm test
pnpm --filter @strukt/site dev    # strukt.app at http://localhost:4200
pnpm --filter @strukt/docs dev    # docs.strukt.app at http://localhost:4300
```

Load a plugin into Orca as a development folder with `orca plugin dev load plugins/orca/strukt` ([Install](docs/user/orca/install.md)).

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) and the [original-work rules](docs/original-work.md). AI coding agents start with [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE)
