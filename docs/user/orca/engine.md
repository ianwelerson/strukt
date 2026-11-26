# Strukt Engine

Strukt Engine runs Strukt's own queue, workflows and memory governor on Orca's workspaces. Orca's word is workspace, so the plugin says workspace everywhere.

## Where you see it

- **The Strukt panel** in Orca's right sidebar: Now, Workspaces, Queued and Memory. Each tab's expand button opens the board on the same tab.
- **The board**, a full-size tab (<kbd>⌘</kbd> <kbd>⌥</kbd> <kbd>B</kbd>, or **Strukt: Open the board**): the same tabs plus Workflows.
- **The status bar item** with free memory and work slots.

![The Strukt panel: Now, Workspaces, Queued and Memory.](images/panel-strukt.png)

## Workspaces

Every Orca workspace shows, grouped by project. A group closes to one status line, and stays the way you left it.

- **Followed** workspaces move through their project's workflow. Workspaces started from the queue are followed from the start. Others say so and have **Follow**.
- Every workspace counts for memory and work slots, followed or not.
- **Large** takes two work slots. **Fast** skips Scope and Inspect. Both belong to the workspace and can change while it runs.
- **Change workflow** keeps the phase when the new workflow has one with the same name. Otherwise it starts at the new workflow's first phase and tells the agent.

A status only says what's true: Not started before any agent runs, Working while the agent works, Plan to approve after a scoping turn ends.

## Queued

The queue is your list of briefs, in your order. A brief starts as a new workspace when memory and a work slot allow.

![The queue as steps, with what each item waits for and its size.](images/board-queue.png)

- **Size:** a brief without one gets a guess from its words (Small, Medium or Large, no AI). Large takes two work slots. You can change it.
- **Waits for:** an item can wait for other items or followed workspaces, each until it's ready for review, done or merged. Loops are refused. Work in the same project builds on the branch it waits for.
- **When that branch merges,** a card asks to move the workspace onto its base: it rebases without the merged branch's commits, force-pushes safely and changes its PR's base. A conflict changes nothing.
- **Pause** skips one item until you resume it. **Pause the queue** stops new starts, and running workspaces keep going.
- **Per project:** each project can have its own limit. A project at its limit waits without holding up the others.

## Assigned to you

The board's Queued tab lists the work assigned to you that isn't queued yet:

- **GitHub issues** of each project's repo, through the GitHub CLI (`gh`) you're signed in to.
- **Linear issues**, once you **Connect Linear** with an API key. The key is kept in Orca's encrypted plugin storage. A Linear issue asks which project it's for.

**Add to the queue** makes it a queued item with the ticket's link and words. Nothing joins the queue until you add it.

## Adds itself

A brief can join the queue on its own: every hour, day or week, every so many minutes, on a cron line in this Mac's time, or when a tracker item is newly assigned to you. A schedule that came due several times while the Mac slept adds one brief. The queue starts it like one you added.

By default, a newly assigned item doesn't start. Strukt tells you, and the item waits in Assigned to you until you add it. Anyone who can write an issue writes what the agent would read, so start them on their own only when you trust everyone who files issues.

With Start them on their own on, the brief is yours: your instructions and workflow, with the item's key, title and link under them, and its description marked as the author's text. Each of these adds at most 10 briefs a day.

## Workflows

New workspaces follow the project's default workflow, and briefs follow the one you pick. A workflow is a list of phases (Scope, Build, Inspect, Open PR, Confirm, Wrap up, or your own), each with optional instructions and the requirements that must pass before the workspace moves on.

![Workflows and their phases on the board.](images/board-workflows.png)

Workflows are the same YAML files Strukt for Mac reads, in the repo's `.strukt/workflows/`. Editing one applies to the workspaces that follow it, and they keep their place by phase number.

Before an agent pushes, the engine wants the project's checks to have passed on the exact commit (a pre-push hook in each followed worktree). The checks run without your credentials. The repo's own git hooks keep running too. The hook keeps agents to the plan, it isn't a lock: an agent running as you can still go around it.

## Memory

![Memory and slots on the board.](images/board-memory.png)

- **Work at the same time:** Auto runs as many as memory allows, up to the number. Fixed always runs the number.
- **Levels:** OK, Tight, Critical and Emergency, set as free memory. They must stay in order, or Strukt's defaults apply and the board says why.
- **Act on pressure** (off by default): at Critical the heaviest tool run pauses and the newest turn of the heaviest workspace stops (its session stays). At Emergency paused runs stop. Hung tool runs and leftovers of removed workspaces stop too. Your terminals are never paused. Off, the Governor log says what it would have done.
- **History:** free memory for the last 24 hours, with what the governor did marked on it.

Memory comes from tools that come with macOS (`vm_stat`, `sysctl`, `ps`, `lsof`). A process belongs to the workspace whose folder it runs in. While an agent works, the Mac stays awake (`caffeinate`), the display doesn't.

## Strukt in a bot

The board's Now tab has the command that gives one of your Orca bots Strukt's tools (`orca bot tools add`). Run it once. The bot's chat can then:

- read Strukt: a snapshot, the queue, what needs you, memory and work slots,
- ask Strukt to add a brief to the queue, start a queued item now, or pause or run the queue.

Each ask waits in **Needs you** as a card with **Do it** and **Not now**. Nothing happens until you say yes, and no answer in 15 minutes is a no.

## Settings

Every setting is in Orca's Settings, Plugins, Strukt Engine, and the board changes the same ones. The [reference](reference.md#strukt-engine) lists them all.
