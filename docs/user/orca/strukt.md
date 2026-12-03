# Strukt

The Strukt plugin runs Strukt's own queue, workflows and memory governor on Orca's workspaces. Orca's word is workspace, so the plugin says workspace everywhere.

## Where you see it

- **The Strukt panel** in Orca's right sidebar: Now, Workspaces, Queued and Memory. Each tab's expand button opens the board on the same tab.
- **The board**, a full-size tab (<kbd>⌘</kbd> <kbd>⌥</kbd> <kbd>B</kbd>, or **Strukt: Open the board**): the same tabs plus Workflows.
- **The status bar item** with free memory and work slots.

![The Strukt panel: Now, Workspaces, Queued and Memory.](images/panel-strukt.png)

## Today

Today is off until you turn it on in **Settings, Plugins, Strukt**. Then it is the board's first tab, and the sidebar panel shows the day's headline and your next meeting. The tab opens with a large greeting, with your name when you set **Your name**, and the day in one line. Below it are setup cards (connect a calendar, a calendar that isn't syncing, GitHub sign-in), each with **Hide**, then the next meeting with **Join**, today's calendar with free time and the agent starts to approve, First up, and review requests and failing checks. To bring a hidden card back, clear it from **Today: hidden cards** in the plugin's settings.

- **Connect a calendar**: paste your calendar's secret address in iCal format. Google Calendar, iCloud and Outlook each have one in their settings. Strukt keeps it in Orca's encrypted plugin secrets and reads it every 10 minutes.
- **The plan**: what needs you, placed in your free time, and Queued items to start before meetings of 30 minutes or more. Nothing starts until you press **Approve**. Starts before the same meeting go one minute apart. Then each start waits for its time, memory and a work slot, and says why when it waits. **+5**, **−5** and **Take out** change an entry.
- **Meetings**: **Prep** shows what the meeting is about and what needs you there. **Link to…** adds a ticket, a pull request or `owner/repo#123`, and a weekly meeting keeps it. **Join** opens the meeting link. After the meeting, paste your notes and **Find action items**. Each draft becomes a ticket in Linear or a GitHub issue only when you press **Create** and confirm.
- **What needs you**: one row per ticket, pull request or workspace, with **Snooze** (an hour) and **Dismiss** (until something new happens to it).
- **Reviews and failing checks**: review requests on other people's pull requests, failing checks on yours, and a failing run on a project's default branch. **Add to Queued** adds a brief. **Start now** asks first, then starts a workspace. Without `gh` signed in, it says how to sign in.
- **Standup**: what moved since your last work day, to copy as plain text, Markdown or chat bullets. **Tomorrow's first item** shows in tomorrow's brief. Nothing posts.
- **Meeting alerts**: one notification a few minutes before each meeting you accepted. Orca's notifications have no buttons, so **Join** is in the Today tab.

**Write with AI** (off by default) asks the Claude CLI you are signed in to for action items in your notes. Your notes are sent to it, and only then.

## Workspaces

Every Orca workspace shows, grouped by project. A group closes to one status line, and stays the way you left it.

- **Followed** workspaces move through their project's workflow. Workspaces started from the queue are followed from the start. Others say so and have **Follow**.
- Every workspace counts for memory and work slots, followed or not.
- **Large** takes two work slots. **Fast** skips Scope and Inspect. Both belong to the workspace and can change while it runs.
- **Change workflow** keeps the phase when the new workflow has one with the same name. Otherwise it starts at the new workflow's first phase and tells the agent.

A status only says what's true: Not started before any agent runs, Working while the agent works, Plan to approve after a scoping turn ends.

Orca lets Strukt type into an agent's terminal only in the workspace you have open. When a phase's next step can't go yet, or the agent ends a turn in Build without a commit (often to ask you something), the workspace waits in **Needs you** with **Open the workspace**. Read what the agent said and answer it there.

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

### Requirements in Orca

Every requirement a phase lists runs in Orca, as in Strukt for Mac.

| Requirement   | How it runs in Orca                                                                                                                                                                    |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Local checks  | **Run the checks** runs the project's checks command on a clean copy of the exact commit.                                                                                              |
| One commit    | One commit against the base, or **Keep several commits**.                                                                                                                              |
| Code review   | A review agent reads the branch and lists what to fix. Its findings go to the workspace's agent, and the review runs again on the fixed commit. **Ship with the findings** skips them. |
| Explanation   | The draft PR's description has a summary and a How to test section. If it doesn't, the agent is asked once to add them.                                                                |
| Preview check | A preview agent opens the preview in Orca's browser at each screen size, looks for problems and takes screenshots.                                                                     |
| Visual match  | The same agent compares the preview with your design reference. **The difference is intended** passes it.                                                                              |
| PR evidence   | The PR description has the screenshots. GitHub takes images only through its page, so drag them in and press **I added the screenshots**.                                              |
| Wrap-up note  | For a workspace started from a ticket, **Post the note** comments on it with the PR's link and a few sentences from its description.                                                   |

The review and preview agents are check agents. Strukt starts one in the workspace, with the same agent the workspace uses (Claude Code or Codex), in a terminal you can see. A check agent only reads: Strukt blocks edits and every command that could change something. When it's done it reports to Strukt and its terminal closes. A check starts on its own up to three times per phase, while the workspace's agent isn't working. After that, **Run the review** or **Check the preview** starts it. If a check agent asks you something, the workspace waits in Needs you with **Open the check**.

In Open PR, once the other requirements pass, open the draft PR yourself or press **Have the agent open it**. The phase moves on once the PR is open.

The preview check needs to know where the preview is. Set it in the repo's `.strukt/project.json`:

```json
{
  "strukt": {
    "verify.previewUrl": "https://{slug}.preview.example.com",
    "verify.sizes": "375x812, 1280x800",
    "verify.reference": "design/home.png",
    "verify.nonUiFiles": "**/*.md, docs/**"
  }
}
```

`{branch}`, `{slug}`, `{sha}`, `{short}` and `{pr}` fill in from the workspace. A URL that names the branch is checked once the draft PR is open. A change that touches only files that aren't UI skips the preview check, the visual match and the evidence. The reference is a page's URL or an image in the repo. Without a preview URL these three are skipped, and without a reference the visual match is.

Only the workspace's own agent moves its workflow. An agent another Strukt plugin starts there for its own task, like a dashboard's Change with AI, is left out.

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

Every setting is in Orca's Settings, Plugins, Strukt, and the board changes the same ones. The [reference](reference.md#strukt) lists them all.
