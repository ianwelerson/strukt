<p align="center">
  <img src="packages/brand/app-icon.svg" width="112" height="112" alt="Strukt icon">
</p>

<h1 align="center">Strukt</h1>

<p align="center">
  <b>Structure for building with AI.</b><br>
  Run many AI agents at once, each on its own branch. Strukt starts work when your Mac has the memory for it and runs your checks before anything is pushed. Use it as a Mac app or inside Orca, and bring its dashboards to Claude as skills.
</p>

<p align="center">
  <img alt="Strukt for Orca: alpha" src="https://img.shields.io/badge/Strukt%20for%20Orca-alpha-5CCF95?style=flat-square&labelColor=17191C">
  <img alt="Strukt Skills: coming soon" src="https://img.shields.io/badge/Strukt%20Skills-coming%20soon-F0B43C?style=flat-square&labelColor=17191C">
  <img alt="Strukt for Mac: coming soon" src="https://img.shields.io/badge/Strukt%20for%20Mac-coming%20soon-F0B43C?style=flat-square&labelColor=17191C">
  <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-F1EFE9?style=flat-square&labelColor=17191C">
</p>

<p align="center">
  <img src="apps/site/public/shots/today.webp" alt="Strukt for Mac on Home's Overview: the next meeting, today's calendar with agent starts to approve, and what needs you first." width="100%">
</p>

> [!NOTE]
> Strukt for Orca is out as an alpha, in [Orca’s plugin directory](https://orca.dev/plugins/ianwelerson/strukt). Feedback is welcome in the [issues](https://github.com/ianwelerson/strukt/issues). Strukt Skills and Strukt for Mac are coming soon. The [docs](https://docs.strukt.app) show how to run each one today. Free and MIT licensed, with no account and no telemetry.

## What Strukt does

**In the Mac app and the Orca plugins**

- **Agents side by side.** Every task gets its own branch and worktree, so several agents work at once without touching each other's files.
- **Work that waits for memory.** Strukt watches free memory, starts queued work when there is room and pauses heavy runs before your Mac starts swapping.
- **Checks before the push.** Your repo sets the phases. Reviews, checks and previews run before anything leaves your Mac.
- **A queue in the right order.** A brief needs no ticket. It waits in Queued and starts once what it depends on is done.
- **Your day, planned.** Today lays out meetings, free time and what needs you, and starts queued agents before a long meeting once you approve.
- **You merge.** Agents open the PR. Marking it ready, approving and merging stay yours.

**Everywhere, Claude included**

- **Live dashboards.** Charts and tables from your own MCP servers and APIs, built by asking and refreshed without spending tokens.
- **Set up once in the repo.** Workflows, dashboards and connections are files in `.strukt/`, so the whole team gets the same setup in any product.
- **Asks before it acts.** Risky steps ask first, and nothing gets posted until you send it.

## Products

The queue, engine, workflows and dashboards are one open-source core. Each product puts that core where you already code, and they all read the same `.strukt/` folder in your repo.

| Product             | What it is                                                                                                             | State                             |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| **Strukt for Orca** | Three plugins that bring Strukt's engine, dashboards and editor into Orca workspaces                                   | Alpha, in Orca’s plugin directory |
| **Strukt Skills**   | Strukt's features as skills for Claude Code and the Claude apps. The first builds live dashboards from your connectors | Coming soon                       |
| **Strukt for Mac**  | The full app, a code editor built on VS Code's workbench where every task runs in its own space                        | Coming soon, build from source    |

### Strukt for Orca

- **Strukt:** Queued, work slots, the memory governor, workflows with phases and checks, Today, and every Orca workspace by project.
- **Strukt Dashboards:** repo dashboards from MCP servers and HTTP APIs, Strukt's builder, Build and Change with AI, and connections with encrypted secrets.
- **Strukt Editor:** VS Code for the workspace in focus, in an Orca tab, following Orca's light or dark theme. Extensions come from Open VSX.

<p align="center">
  <img src="apps/site/public/shots/orca/board-today.png" alt="The Strukt board inside Orca on Today: meetings, reviews and failing checks, and what to start." width="100%">
</p>

The plugins live in [`plugins/orca/`](plugins/orca). The [Strukt for Orca docs](https://docs.strukt.app/orca) cover installing and using them.

### Strukt Skills

- **Strukt Dashboards:** ask for a dashboard of the services you already connect to Claude, like Linear, GitHub or Sentry. You get a private artifact that refreshes while it's open and installs as a desktop app.

A skill works in any repo and needs nothing else from Strukt. What it makes is ready for Strukt for Mac and Strukt for Orca if you add them later. The skills live in [`skills/`](skills). The [Strukt Skills docs](https://docs.strukt.app/skills) cover installing and using them.

### Strukt for Mac

- **Every task gets its own space.** A new branch in its own git worktree, with separate ports, environment variables, terminals, editor tabs and AI session. Jump between spaces with <kbd>⌘</kbd> <kbd>K</kbd>.
- **Your day, planned around meetings.** Today opens Home on your meetings, free time, what needs you first and what happened overnight, and starts queued agents before a long meeting once you approve.
- **Start with a sentence.** Home is one long chat that knows all your projects and spaces. It shows you the brief it will start with, then waits for your yes.
- **Or queue it up.** Write a brief and add it to Queued, no ticket needed. It starts once there is memory free and anything it depends on is done.
- **A full code editor in every space.** Built on VS Code's workbench, with extensions from Open VSX, terminals and source control.
- **Code Review.** PRs waiting for you, reviewed with AI in their own checkout. You post.
- **In the terminal too.** Every action has a command, and a terminal dashboard shows the same state as the app.

<table>
  <tr>
    <td width="50%"><img src="apps/site/public/shots/work.webp" alt="The Work board in the Mac app: Todo, Queued, In progress, In review and Done."></td>
    <td width="50%"><img src="apps/site/public/shots/review.webp" alt="Code Review in the Mac app: a pull request with findings and Approve, Request changes and Comment."></td>
  </tr>
</table>

The [Strukt for Mac docs](https://docs.strukt.app/mac) cover the app, and [Build from source](https://docs.strukt.app/mac/build-from-source) shows how to run it.

## Your setup lives in the repo

Workflows, dashboards and connections are plain files you commit in `.strukt/`. Someone in Orca, someone on the Mac app and someone using a skill in Claude see the same boards and the same phases, because every product reads them with the same parser. Secrets stay with each person, on their Mac or in their Claude connectors, and never go in the folder.

## Status

|         |                                                                                                                    |
| ------- | ------------------------------------------------------------------------------------------------------------------ |
| Docs    | [docs.strukt.app](https://docs.strukt.app) covers every product. The [changelog](CHANGELOG.md) lists each release. |
| Plan    | The [build plan](docs/plan/strukt-build-plan.html) covers the core, each product and every delivery.               |
| Design  | Every product is built from [`@strukt/ui-kit`](packages/ui-kit). See [DESIGN.md](DESIGN.md).                       |
| Mac app | Apple silicon, macOS 13.5 or later.                                                                                |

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
