# Concepts

The ideas behind Strukt, and how they fit together.

## Projects

A project is a whole repo, or one app of a monorepo. When you add a repo, Strukt reads it: its remote and default branch, its apps (from `pnpm-workspace.yaml`, `package.json` workspaces, `turbo.json` or `nx.json`), its commands and an icon. In a monorepo you choose which apps become projects. The whole repo is always offered too. Add a project shows the whole repo first and the apps under it. Each item you check becomes its own project in the sidebar, with its own spaces and settings: the whole repo for work that crosses apps, each app for work inside it. An app with an empty setup command uses the whole repo's. An app runs with its `dev`, `start`, `serve` or `storybook` script, or one with a prefix like `api:dev`. A folder with none of these is listed under **Left out** with why, and you can check it to add it anyway (`strukt projects inspect` lists them too).

The last step of Add a project asks where to save the project settings:

- **Only on this Mac**: just for you. Add them to the config space later from Project config › Saved in the repo.
- **In the repo**: Strukt writes each project's name, commands and environments to `.strukt/` and adds them to the repo's [config space](strukt-folder.md#the-config-space), starting it when there is none (**Project config**, on `strukt/config`), with those files copied in and left for you to commit. Nothing is committed or pushed for you. When someone else adds the repo, Strukt uses them: Add a project, `strukt projects add` and Home all get the same names, commands and environments. An app gets the whole repo's environments unless its own file lists some.

A project holds what every space in it needs: commands (setup, run, checks), environments, a workflow, AI settings, references and notes for agents. Its configuration can live in the repo, in `.strukt/`, so everyone who opens the repo gets the same setup. See [The `.strukt/` folder](strukt-folder.md).

Clicking a project in the sidebar opens its [project page](screens.md#project-page). The gear there opens its [project config](screens.md#project-config).

### New projects

Add a project also starts from a repo that isn't on your Mac yet, or from nothing.

- **From GitHub.** Once GitHub is connected (your GitHub CLI login or a token), Add a project lists your repos there. Search them, or paste any repo's link or `owner/name`, like an open-source project. **Clone and continue** clones it into the folder in **Where**, your code folder unless you pick another, then reads it as usual: apps, commands, environments and its `.strukt/`. **Where** offers your other project folders, and **Choose a folder…** takes any folder. With no code folder yet, Add a project asks for one right there. A repo already in one of your project folders, or already a project, opens as it is. If the clone fails, Strukt says why and shows the command to run yourself. Then pick the folder with **Choose a folder…**.
- **Create a new project.** Pick a starter (Vite, Next.js, Nuxt, Astro, SvelteKit, SolidStart, Vue, React Router, Expo, Hono) or type any name `npm create` takes. The starter's questions show as fields. Strukt runs it with your answers as flags in the folder in **Where** (your code folder unless you pick another), so nothing waits for a terminal, and shows its output. Then it makes the folder a git repo with a first commit, when the starter didn't. A starter Strukt doesn't know runs with its defaults. If a starter stops or waits for an answer, **Finish in Terminal** runs the same command there. When it's done, **Continue** picks up the folder. **Back** changes the answers and runs the starter again. The first commit needs your name and email in git (`git config --global user.name` and `user.email`).
- **It becomes a project**, with commands read from `package.json` that you can change before adding it.
- **Connect it to GitHub.** Create a repo (for you or one of your organizations, private or public) or use an existing empty one. Strukt checks the repo has no commits, sets it as `origin` and pushes the default branch. Nothing happens until you press **Continue**, which says what it does (**Create repo and push…** or **Push to repo…**) with a line above it naming the repo. It then asks once more, naming the repo, whether it is private or public and the branch it pushes, and goes ahead only when you confirm. If it fails, the step stays, says why, and Continue tries again. **Not now** keeps the project on this Mac and leaves Repo settings out.
- **Repo settings**, optional. Answer a few questions (who works on it, how changes land, who can see it, who to add) and click **Propose settings**. The AI proposes branch protection, a description and topics, merge options, visibility, labels and access. Without an AI, or when it can't answer, the proposal comes from your answers. Each change is made on GitHub only after you confirm it, and you can undo it in the repo's settings there.

### Environments

Every project has **Main**. Add others for staging or long-lived branches: each can set its own base branch, URL, preview URL template, workflow, references and notes. When a long-lived branch is merged or deleted, Strukt asks once whether to remove its environment or keep it.

## Spaces

A space is one piece of work. Each space gets:

- a **git worktree** on its own branch, in Strukt's own folder (never inside your code folder),
- its own **ports** (a block of ten between 40000 and 49150, checked free before use and written into its env files) and copies of the ignored files the project names (like `.env`),
- **notes** in `.strukt/local/` (the brief, plans, attachments, a ticket copy, evidence), never committed,
- its own **terminals**, **editor state** and **AI session**.

Most spaces have no ticket. You can link one any time.

Dependencies are fast to set up. When a space's lockfile matches the main checkout, Strukt clones `node_modules` with copy-on-write (APFS), so they take no extra disk and no install. Otherwise the project's setup command runs.

A space moves through states you see in the sidebar: setting up, working, needs you, in review, paused, done. A setup that fails marks only that space, with the error and **Retry**.

Each space has a **status line**: one short line on where its work stands, like “Fixing the failing cart test”. The space's agent keeps it current with Strukt's `set_status_line` tool, and you can set or clear it with `strukt spaces set-status-line`. It holds at most 80 characters and never moves the space in the list.

**Archive** stops the space's terminals and run command, removes the folder in the background and frees its ports, but keeps the branch, a checkpoint and the notes. **Restore** brings it back with your uncommitted work. **Clean up merged spaces after 7 days** does this by itself after a merge.

### Approvals

Each space has a level that says what its agent runs without asking:

- **Ask often**: reads, searches, the project's scripts and tools, commits and edits in the space run. Installs, new branches, rebases and anything else ask. Deleting a whole folder asks too, except folders a build or install makes again (`node_modules`, `dist`, `.next`, `target`, temp folders).
- **Ask for risky** (the default): also runs everyday dev work. Installs from the project's package manager, other languages' tools (`pytest`, `cargo`, `go`, `make`), scripts in the space, new branches, merges, pulls, and rebases while the branch isn't pushed, web pages it reads, Docker reads and databases on this Mac. It still asks before big deletes, `git reset --hard`, rewriting commits already pushed, sending data to other hosts, remote databases, deploys and anything outside the space.
- **Don't ask**: runs every command in the space. It asks you to confirm when you pick it. Programs that act outside the space's sandbox still ask: `sudo`, `open`, `ssh`, `kill`, Docker containers, `brew install`.

At every level the sandbox and Strukt's refusals hold (your secrets, Strukt's data and other spaces stay out of reach, `git push` goes through Strukt), and pushes, pull requests, starting the Run and MCP tools ask. **Always allow** on a card still works on top.

New spaces and queued items start with **Settings › AI › Approvals**, or the project's own in its AI tab. New space, Add to queue and Home's **Ready to create** card each let you pick another, and a queued item carries its level into its space. In a space, the shield chip in the message box shows the level and changes it from the next command. Activity records each change. Only you change it.

The agent knows its level. Its instructions say what runs without asking and what asks you, so it plans around the asks. When you change the level, your next message tells it the new one.

### Editor mode and AI mode

Each space opens in one of two modes. Switch with the switch in the space's header or ⌃⌘A. The space remembers its mode.

- **Editor**: the code is the center, with the full VS Code workbench, and the AI panel on the right.
- **AI**: the conversation is the center, with a Changes panel beside it. Click a file to see its diff, with **Keep** and **Revert** per change and **Ask about this**. **Open in editor** jumps to that line in Editor mode.

The editor stays warm in the background, so switching is instant. Strukt keeps the editors of your two most recent other spaces warm too. Settings › Memory › Warm editors changes how many.

#### When the editor is off

The AI and the rest of Strukt work on any code. The editor's tooling depends on the language (the repo's `docs/testing/languages.md` has what each one gets). **Use the editor** in a project's Editor settings, or on its page, decides whether its spaces get the editor:

- **Auto** (the default): the editor is on. Strukt reads the project's files on this Mac to find its languages. When none of them has editor tooling in our tests (Python, Go, Rust or Vue alone), a note suggests turning the editor off. It never turns it off by itself, and **Dismiss** hides the note for that project.
- **On**: the editor is on, with no note.
- **Off**: spaces open in AI mode, and no editor server or editor frame starts for them, which saves memory. The Editor tab is greyed out, AI mode says **Editor off for this project** with a link to the setting, and files the AI names open in the Changes view.

It layers like other settings: Settings › Editor sets it for every project, a project overrides that, and a space can override its project from the `strukt` command.

### Your hands on it

- The space's **terminals**: **Terminal** in the space's header, or ⌃⌘T, opens a dock at the bottom of the space. It stays there in **Overview**, **AI** and **Editor**, so you can run a dev server or an install while you keep talking to the AI. A terminal opens in the space's folder on its branch, with your shell's setup and the space's port in `PORT`, and runs as you, outside the agent's sandbox. **+** adds more, and they show as tabs. A tab with a dot has something running in it. **Hide** (or ⌃⌘T again) folds the dock away and leaves everything running. Closing a terminal tab while something runs in it asks first, since closing stops it. Terminals keep running when you switch spaces or close the window, and stop when you archive the space. They work with the editor off too. In the editor, ⌃` and Terminal › New Terminal open the same dock: a space has one set of terminals. When a space's terminals and what runs in them (a dev server, a watcher) use a lot of memory, the space gets a memory mark in the sidebar (its tooltip says how much, like “Terminals use 2.1 GB”) and the status bar's memory item shows it too. The space's **Overview** then lists what runs, with **Open terminal** and **Stop terminals**, which asks first. Strukt never pauses them on its own. The line is a share of the Mac's memory (Settings › Memory › Terminals).
- The **Run** panel (the project's run command with the space's ports, Stop and Restart). The space's agent reads it too and can stop it. When it wants to start it, it asks you first.
- **What a space listens on**: the ports its processes really listen on (its Run command, its terminals, the dev servers its agent started and anything in its port block) and the local addresses they printed, such as `Local: http://localhost:5173`. An address shows as live while something listens on its port. `strukt spaces listening <space>` lists both.
- **Take over** opens the AI session in a terminal in the space's dock while no turn runs. Messages wait until you **Hand back**.
- **Show the AI's commits as staged changes** lets you read and commit the agent's work yourself.

## Chapters

A long session gets slow and expensive. A chapter is one session. A new chapter starts fresh from a handover.

- **Start a new chapter**: the small model writes a handover (decisions, state, open to-dos, files). You edit it, choose what to carry (space notes, open to-dos, the last five messages), and the new session starts from it. Starting a chapter spends no tokens until you write.
- Above **Suggest a new chapter above** (70% of the context window by default), a bar suggests one.
- **Spin off a new space instead** carries the handover into a new space.
- **Names**: a chapter is named after its first exchange (by the small model, or from your first message when there is none). **Rename this chapter** in the chapter menu gives it your own name. Strukt never replaces a name you gave.
- Old chapters stay: **Read it**, **Ask about it** (a read-only copy, so the live session isn't touched), **Use as source** (attach it to a message), or search them.
- **Compact** shrinks the session in place, after the current turn.

## Home

Home is a long-running chat that knows every project, space, tracker item, review and card. Ask it what needs you, what a space is doing, or to start something.

- **It asks before it acts.** Home can read anything. Anything that changes something becomes a card with **Confirm** and **Decline**. Some actions only you can take, and Home never has them: merging, marking a PR ready, posting a review, sending the Outbox, answering a space's question. The [command line reference](reference/cli.md) says, for every action, whether Home may run it, must ask, or never can.
- **Start work from chat.** Home finds the project, looks for a ticket only when you name one, finds related spaces to stack on, writes a brief and shows **Ready to create**. Confirm starts the space, sets it up and waits, or adds it to the queue.
- **Ask about a space** without disturbing it: Home asks a read-only copy of its session. It can also read a space's conversation and a dashboard's latest rows.
- **What it sees** follows your features: with Work, Code Review, Activity, Skills, Time sheet or Travel mode off, Home has none of its tools. It gets the MCP servers added for the whole app, never a project's own.
- **Memory**: what Home remembers about you, each project and your rules, kept across chapters. You see and edit it in the Memory panel.
- **Morning brief and digests**: what happened since you last looked, written from Strukt's own event log.
- Home starts a new chapter at the end of each day, carrying memory and open to-dos.

### Project chat

Each project has its own chat: Home scoped to that project. It has the same cards and tools, sees the project's MCP servers, can start spaces after a confirm, and can explore a server to suggest a dashboard. Its usage counts toward the project, as its setup.

### Provider, model and effort

Every chat's composer (a space's, Home's and a project's) has one menu for the AI provider, the model and the effort. Home and spaces start on what **Settings › AI** says: a model you set there, or automatic model choice. A model you pick lasts for the open chapter (in a space, for its next chapters too). Work with a model of its own starts on that model in a fresh chapter: building dashboards runs on Sonnet 5.5 at medium effort. Switching provider in a chapter that has talked starts a new chapter that carries the last messages, because one provider can't carry on another's session.

### Choosing models

With **Choose the model for each kind of work** on (the default), work you haven't picked a model for starts on the model and effort that fits it. Settings › AI lists what each kind starts on.

| Kind of work                                     | Starts on (Claude)                                |
| ------------------------------------------------ | ------------------------------------------------- |
| Spaces                                           | Opus, medium effort                               |
| Items estimated 2 or less                        | Sonnet, medium                                    |
| Items estimated 5 or more, refactors, migrations | Fable when your account has it, else Opus at high |
| Home and project chats, reviews                  | Sonnet, medium                                    |
| Sub-agents that search and read                  | Haiku, medium                                     |
| Titles, summaries and sorting                    | Haiku, medium                                     |

The rules name kinds of model (small, balanced, frontier, flagship), not versions. When your account lists a newer Claude model, Strukt uses it with no update. A model you pick wins: in Settings, for a project, for a space or for a chat. A chapter keeps the model it started on.

Sub-agents run up to **Sub-agents at once** in each space or chat (3 by default, 0 turns them off). Home and project chats can use them too. Searching sub-agents run on the small model. Edits and decisions stay on the main one.

## Work and the queue

Work is your queue of things to build. It holds two kinds of items side by side:

- **Briefs**: a title, the project and environment, and the instructions the agent starts from, in your words. No ticket needed. You can edit and reorder a brief until it starts.
- **Tracker items assigned to you**, from every connected tracker. With no tracker connected, Work is just your briefs.
- **Priorities** come from Linear, and from a tracker's MCP server when it gives one (names like Highest or P1, or Linear's numbers). Others show none.
- **Workspaces**: Linear's key or sign-in reaches one workspace. Another workspace comes through its own MCP server. The same key in two workspaces shows as two items.

When Work has no tracker items, a line above the board says why, with what to do: **Connect a tracker**, **Map it** for a tracker connected through MCP that isn't mapped yet, **Sign in** when a tracker's sign-in ran out, or **Refresh** when nothing is assigned to you. A tracker fetches its items as soon as it is mapped, then every 5 minutes.

Linear connected both with its API and through its MCP server lists the same issues twice. Work shows each one once, from the API, and the MCP source says **same items as Linear, shown once**.

A project picks its trackers, and for each one its teams, on its **Work items** settings tab (Linear's team is the key prefix, like ENG for ENG-12). Setup asks for each project's tracker too. When a project has none and you connected exactly one, its page offers **Link** for it. Spaces started from an issue link back to it.

The board has five columns: **Todo**, **Queued**, **In progress**, **In review** and **Done**.

- **Add to queue** (⌃⌘⇧N) asks how the item runs: **Normal** (plan, implement, review, PR, verify) or **Fast** (fix and open the PR, choose checks at wrap-up). How questions are handled: **Ask me** (they come to Needs you) or **Choose for me**. It also asks for the environment, what it depends on and the instructions. **Settings › Work and queue › New items** sets which **How** and **Decisions** a new item starts with. Items added from Home or the CLI get them too.
- **Dependencies**: an item can wait for another to be ready for review (the default), handed off, or merged. It is stacked on that item's branch, and retargeted and rebased when the base merges.
- The **engine** starts queued items in order, as slots and memory allow (only slots with [Pace work by memory](#pace-work-by-memory) off, after any spaces waiting for a slot). You choose the work: Strukt works only on what you put in the queue.
- **Status suggestions**: when a space starts, its tracker item moves to “started” (a setting). Every other move (ready for review, merged) is a suggestion you confirm, and never goes backwards.
- **Iterations**: when a merged item's status moves back, it returns to Todo. Starting it again opens a new iteration in the space it had, with a new PR (see [New iterations](#new-iterations)).

Spaces you start by hand never go through the queue.

### Scheduled and triggered briefs

A brief can add itself to the end of the queue on its own, then waits its turn like one you added:

- **On a schedule**: every so many minutes (5 at least), or on a cron line in your Mac's local time, like `0 9 * * 1-5` for weekdays at 9. Work shows common cron lines in words, like Weekdays at 09:00, with the line itself on hover. A schedule that came due while the Mac slept adds its brief once, not once per missed time. While the last brief it added still waits in the queue, it adds no other.
- **On an event Strukt already watches**: a PR merged or closed, a check failed on a PR, a PR waiting for your review, a tracker item assigned to you, or one that came back after it was done. PR and tracker events count in the brief's project, or in any project when you ask. The brief that comes in says why it was added, like “PR #12 was merged, in the space "cart"”. Only events after you made it count, and several failing checks on one PR add one brief.

Each one adds at most 10 briefs a day (**Settings › Work and queue › Scheduled briefs**), and that setting turns them all off. They stay idle while Work and queue is off. Make and change them with `strukt triggers add`, for example `strukt triggers add --title "Update dependencies" --project-id <project> --cron "0 9 * * mon"` or `--event pr_merged`. `strukt triggers list` shows when each adds itself next and why it last added nothing, and `strukt triggers run-now` adds one at once.

## Workflows and requirements

A workflow is a list of phases and the requirements that must pass. **Free-form** (no phases) is the default. **Ship as draft PR** runs Scope, Build, Inspect, Open PR, Confirm and Wrap up. Environments pick one, and a space can switch.

The app has one workflow every project follows (**Settings › Pull requests**). A project can customize it from its **Workflow** tab: the editor starts from a copy of the app's, checks every change and saves it as YAML in the repo's `.strukt/workflows/` when the project keeps its settings there, otherwise in Strukt on this Mac.

Requirements are checked by the engine, not asked of the agent, and they are never waived:

| Requirement       | Passes when                                                                                                                                                                                                                                     |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Code review       | The newest commit was reviewed and nothing it found is still open                                                                                                                                                                               |
| Local checks      | The project's checks pass on the exact commit, before any push. When they fail, the message names the command and shows its last lines. With **Single CI run** on, they run once on the final commit, after the phase's other requirements pass |
| Preview check     | The commit's own preview was checked, with screenshots newer than the commit                                                                                                                                                                    |
| Visual match      | Every screen size is within tolerance of the design reference                                                                                                                                                                                   |
| One commit per PR | The PR is one commit against its base, or you approved keeping several at its latest commit (a new commit asks again)                                                                                                                           |
| Wrap-up note      | One comment on the ticket: the PR link, a short summary, evidence                                                                                                                                                                               |
| PR evidence       | The PR has a evidence section with screenshots (and a GIF and video for behavior)                                                                                                                                                               |
| Explanation       | The work has a summary and How to test                                                                                                                                                                                                          |

A requirement passes without running only for a listed reason, such as a change that isn't UI, or your confirmation. A project with no checks never passes the local checks requirement. It waits for you to push and open the PR, then stands aside with that reason. Reviews don't repeat: after a rebase with the same changes, the earlier review still holds. Small follow-ups get a small check.

## Pull requests

- Strukt opens **draft** PRs only, after you confirm. **Marking a PR ready is always yours.**
- Pushes go through Strukt, which checks the target branch and that checks passed on that exact commit. Protected branches are refused.
- **A project with no checks** is pushed only by you. Strukt never pushes its spaces or opens their PRs on its own, for an agent or a workflow step. The space's **Overview** says so in its Pull request card, with **Set up checks** (the project's **Each space** settings). **Push** and **Open draft PR** stay there for you, and each asks first. When the work is ready, a **Ready to push** card in Needs you tells you. Agents that ask to push are told to hand it to you. Projects with checks work as before: the checks run and are never skipped.
- Once a PR is open, Strukt watches it. **After the PR is open, tell me about** sets what you hear about: merge blockers only, everything, or nothing.
- **Update branch** rebases on the base and force-pushes safely. Never the host's merge button.
- When changes are requested, the space works on them, then offers **Re-request review** once checks are green.

### New iterations

A space keeps its work after its PR merges. When more comes up, like a ticket moved back from QA, **Start a new PR** starts the space's next iteration. It is in the space's Overview, under **Pull request**, and in the header as **New PR**. Starting a tracker item that came back in Work does the same.

- **After a merge**, the space moves to a new branch from its updated base, named after the old one (`feat-x` becomes `feat-x-2`). Commits made after the merge come along. The merged ones don't, so the next PR holds only the new work. The merged branch stays as it was.
- **With the PR still open**, the new iteration's work goes on that PR, on the same branch.
- The workflow goes back to building. An approved plan holds.
- **What's left to do** is optional. It goes to the AI as the iteration starts.
- Uncommitted changes stop it. Commit or discard them first.
- The **Pull requests** card lists the space's earlier PRs with their iteration and state. The timeline shows each merge and each iteration.
- A merged PR can't be opened again from the same branch. Start a new PR instead.

## Code Review

Code Review lists the pull requests that wait for your review on each code host you connect, and looks every 4 minutes.

- Each PR gets its own checkout (a detached worktree), counted toward memory and removed when the PR closes or you hide it.
- **Review with AI** writes a report: its overall call, what is solid, findings numbered F1, F2… with file and line, small notes, and what it checked. It becomes a draft review you can edit.
- **Files** shows each file's diff, the host's threads and your own line comments.
- The review **Chat** reads the whole repo and runs read-only commands. It runs tests in the checkout only when you allow it on that PR.
- **Post** approves, requests changes or comments as you, once you confirm. That click is always yours.

## Needs you

The Inbox. When a space needs a decision, a card asks for it: a question (with a recommended option, never pre-selected), a plan to approve, a login to type, a to-do for you, a comment or failed check on a PR, a reference that changed, a message one space proposes to another, or a Home action to confirm.

- Cards from one turn arrive together, with one notification. Notifications show in macOS whether the app is open or closed: while it is closed the engine posts them (only one of the two ever posts). Clicking one opens Strukt on its screen: the space, Home's Needs you, Code Review or Activity. That works on the banner and later in Notification Center, whether Strukt is open, in the background or closed. **Settings › General › Send notifications** turns every one of them off. A daemon run from the sources posts through `osascript`, which macOS shows as Script Editor's.
- The count on the sidebar, the Dock and the menu bar is spaces asking, not cards.
- With **Choose for me**, routine questions take the recommendation and are listed in the wrap-up. Publishing, deleting, merging, logins and money always ask.

## The engine and the memory governor

The engine is a background daemon. It owns all of Strukt's state. The app, the command line, the terminal dashboard and Home all talk to it. It keeps running when you close the window, survives restarts, and works offline.

The **memory governor** keeps your Mac responsive. Memory is never a question for you:

| Free memory          | What happens                                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------------------ |
| 40% or more          | Queued work may start (one at a time, with a short cooldown)                                                 |
| Below 25% (tight)    | New work waits, sub-agents take turns, idle editors go to sleep                                              |
| Below 12% (critical) | A turn stops, the newest in the space using the most memory (its session is kept), and heavy tool runs pause |
| Below 6% (emergency) | Still this bad 25 seconds later: paused tool runs are stopped                                                |

The levels are settings (Settings › Memory). A level starts the moment free memory crosses its line. It ends only once memory is back past the line by a margin: 5 points for tight, 3 for the others. Tight lasts at least 2 minutes. Editors that woke stay awake at least 5 minutes unless memory turns critical, and editors put to sleep stay asleep at least 3 minutes. So memory hovering at 30% doesn't put editors to sleep and wake them over and over. Critical and emergency are never delayed. The governor never touches the agents themselves, MCP servers, the editor server, Strukt's own processes, or your own terminals and Run panel.

**Slots** decide how many queued items work at once: **Auto** (up to a ceiling of 4, only while memory has room) or **Fixed** (1 to 16, still memory-gated). Items with an estimate of 5 or more take two slots. A space waiting on you frees its slot.

**Spaces you start yourself start at once.** Under pressure the governor makes room elsewhere and tells you, with **Queue it instead** as an option. It never blocks you.

### Pace work by memory

**Settings › Memory › Pace work by memory** is on by default. Turn it off when you would rather set the pace yourself. Strukt asks first and says what changes. With it off:

- Strukt still watches: the levels, each space's memory, Activity, the memory timeline and diagnostics all carry on.
- It acts on nothing: no queued start waits for memory, nothing is paused or stopped, no turn is stopped at critical and editors don't sleep for pressure. Thread and sub-agent limits and paused refreshes stand down too.
- **Work slots alone set the pace.** A space you start opens at once, but its agent waits for a free slot when all are in use. Its panel says **Waiting for a work slot** with its place in line, and it starts by itself when one frees. **Send now** starts it anyway. With 5 slots and 6 spaces started, the 6th waits. With 6 items in the queue, 5 start and the 6th waits.
- Spaces waiting for a slot go before Queued.
- The status bar says **Slots 3 of 5, pacing off**. When memory gets critical, a note says **Memory is low. Strukt isn't pacing work, so things may slow down.**, with **Turn pacing back on**.

Hung commands and processes left by archived spaces are still stopped, and editors still keep the warm pool you set. Turning pacing back on stops nothing at once: the usual rules apply from the next check.

### Priority spaces

Mark a space as **priority** from its **More** menu, or with `strukt spaces set-priority`. A small flag shows in the sidebar and the space header, and clicking the header's flag removes it. A priority space:

- gets a free work slot before other spaces and before Queued,
- with pacing on, is the last to have its tool runs paused or its turn stopped when memory is low, and keeps its editor loaded longest. If it is the only thing left to act on at critical, it is still handled.

Strukt keeps the Mac awake while a turn runs, and optionally through a usage limit so work carries on overnight.

When you quit with work running, Strukt asks: **Keep working** (the window closes and the engine carries on), **Pause everything** (running turns stop and the queue pauses until you resume) or **Cancel**. Work running means a space setting up or working, a turn or review in progress, or a start waiting in the queue. Spaces that only wait for you (needs you, idle after a turn, in review, PR open or approved, paused) don't count, so with only those Strukt quits without asking.

## Travel mode and offline

**Offline** is detected: Strukt checks a secure address every 30 seconds, through your proxy when one is set. A call to a provider that gets through also counts as online. Offline, agents keep doing local work, messages to agents wait and go by themselves when you're back (or now, with **Send anyway**), and anything that leaves your Mac waits in the **Outbox**: pushes, PRs, mark ready, comments, status moves, posted reviews, re-requests. Once you're online, Strukt asks about each item. Nothing goes out on its own.

**Sleep and dropped connections.** When the Mac goes to sleep or the connection drops, calls in flight (MCP servers, trackers, dashboards) stop at once instead of failing minutes later, and each tries once more when you're back online. They show as interrupted in Activity, not as failures, and the server keeps its state. Every MCP call gives up after 60 seconds (30 for a dashboard). **Check again** answers at once and the connection's state updates when the check is done.

**Low-bandwidth mode** is your switch, for hotspots and planes (it needs the Travel mode feature). Agents do local work, one space at a time. Visual checks, recordings and CI waits are skipped, trackers pause and PRs are read every 15 minutes. Requirements stay closed rather than skipped. Strukt offers it when calls start timing out, and only you turn it on.

**Get ready to travel** saves each active space's ticket with comments and relations, checks dependencies, fetches bases and refreshes reference copies, and reports what's done.

**Usage limits**: when a provider's limit is reached, work waits for the reset with a card, or you **carry on now**. A provider billed per use, such as an API key, only meets short rate limits: Strukt tries again after 1, 2, 5, then 10 minutes, without a card. When your Claude account has extra usage turned on, a used-up limit doesn't pause work: Claude carries on and the limit shows as used up.

**Budgets**: set a monthly AI budget in Settings › AI (across all projects) or in a project's AI tab (just that project). Strukt notifies you at 80% and when it is reached. By default, new turns then wait with a card in the space: **Raise it** a quarter, **Carry on once**, or **Wait until next month**. You can choose to only be notified, or to pause the queue instead. Costs are estimates at API list prices. Signed in through the Claude CLI, your plan isn't billed per call, so the figures show what the same work would cost on the API ("≈ $26.82 at API prices"). The usage dialog (the Claude tile in Activity) shows this month against the budget. To hide the amounts on spaces, tiles and the status bar, turn off **Show estimated cost** in Settings › AI. They then show tokens, and the usage dialog still shows the estimates.

## Optional features

Home, Work and queue, Code Review, Activity, Skills, Time sheet and Travel mode can each be turned off in setup or in **Settings › Features**. Off means hidden and idle: gone from the sidebar, the switcher, the status bar and Home's context, with its polling and background jobs stopped. Its data is kept and comes back when you turn it on. Time sheet and Travel mode are off by default. Spaces, the editor and Settings are always on.

## Providers

Everything outside Strukt is a provider: trackers, code hosts, AI agents, CMSs. Several of one kind work side by side and their data merges into one view. The first ones are **Claude** (AI), **GitHub** (code host) and **Linear** (tracker). An MCP server mapped to a kind becomes a provider of that kind: a tracker server's items show in Work next to Linear's. See [MCP servers](mcp.md).

## Layered settings

Settings have three levels, lowest first: **app**, **project**, **space**. A space uses its own value, else its project's, else the app's, else the default. This holds for Strukt's settings and for editor settings (settings and keybindings).

- A row set below the app shows a badge: **this project** or **this space** for its own value, **from app** or **from project** otherwise.
- **Make it the project's** and **Make it the app's** move a value up and clear it where it was. **Use the app's** (or the project's) clears it.
- A project's level lives in the repo's `.strukt/` folder, so it can be committed and shared. A space's level stays on your Mac.
- In a space's editor, what you change stays with that space until you move it up.

The [settings reference](reference/settings.md) says which settings a project can set.

## Skills

Skills are packaged instructions an agent loads. Find them, preview the `SKILL.md` and its files before installing, and install them for every project (Global) or for one project. Strukt installs through the Skills CLI (`npx skills@1.7.6`), the only installer it uses.

- **Where they go.** Global skills go to `~/.claude/skills`. Strukt also reads skills other tools put in `~/.agents/skills`. A project's skills go to its repo's `.claude/skills` and `skills-lock.json`. Commit both to share them. Skills you wrote in the repo, with no lock entry, are labeled “Local to the repo” and have no **Remove**.
- **Which one runs.** A space's agent gets its checkout's skills, then the repo's skills its checkout doesn't have yet (installed after it branched), then Global's. When two have the same name, the first one runs. Installed says so: the project's copy shows “Overrides Global”, and the global one names the projects that run their own. Removing or updating a skill in one scope leaves the other alone.
- **Isolation.** A project's skills reach only that project's spaces. Removing a project and adding it again finds its skills in the repo.
- **Recommendations.** Skills reads each project's files on your Mac and recommends searches, with the reason and the file: “Recommended because harbor uses vitest”, then `vitest.config.ts`. It reads `package.json` (dependencies, scripts and workspaces), `pyproject.toml`, `requirements.txt`, `go.mod`, `Cargo.toml`, `composer.json`, `pom.xml`, `build.gradle`, test and lint configs (Playwright, Vitest, Jest, Cypress, ESLint, Biome), `.github/workflows`, a `Makefile`, `turbo.json`, `pnpm-workspace.yaml` and `nx.json`, at the root and in `apps/`, `packages/`, `services/` and `libs/`. The files stay on your Mac. Skills searches the directory for each recommendation and lists the skills it finds right in the results, each with its reason. Each card has **Preview**, **Install** and **More** in one row. **Install** opens a menu of where to install it (each repo, or **Global**), and a pick opens the preview for that place. **Preview** shows the skill and the scope to install in, and nothing installs on its own. **More › Not for harbor** stops recommending that search's skills in that project only, with **Undo** right after. **2 dismissed** next to the section's title (or **Show 2 dismissed** under the list) lists the ones you set aside, each with **Recommend again**, and **Turn off** (in Skills or **Settings › General › Skills**) stops them.
- **Filters.** **All** is your search's results, or the recommendations when the search is empty. **Recommended**, **Installed** and **Updates** each show one kind, and the search box filters them. **Installed** and **Updates** list each scope (Global, then each project) as a section with its count, where its skills live and an **Update** button when some have updates, then a card per skill with its source, description, a status (“Update available”, “Overrides Global”) and **Remove**. A project with no skills offers **Find skills**.
- **When something fails.** Each failure says why and what to do: no network, no write rights to the folder, a skill the source doesn't have, the CLI taking over two minutes, a crash, or an answer Strukt can't read. An update that stops half way names what updated and what didn't.
- **Agents.** Skills install for every agent you use that reads skills, each where it reads them: Claude's folder always (`-a claude-code`), another agent's own folder through the Skills CLI or a link Strukt makes, or handed to its sessions at start. Installed says which agents get a scope's skills (“for Claude and Kiro”) and marks a skill that goes to fewer (“Only Claude”), such as one installed before you added an agent. An agent that takes no skills says “No skills” on its card. In your own terminal, `claude` follows its own order for a name in both places.

## MCP servers

MCP servers give agents tools. The **MCP** tab in the sidebar finds them in the MCP Registry, recommends them per project from its files, and lists what you have by scope: **Global** for every project, or one project's, saved in its repo's `.strukt/mcp.json`. Nothing runs before you see its exact command or address. **More › Not for web** on a recommendation stops it in that project only, the same as Skills. The tab is always there, even with no servers. See [MCP servers](mcp.md).

## Verification and evidence

Strukt has its own headless browser, separate from yours, with an empty profile. It opens the commit's preview (from GitHub deployments, or the environment's preview URL template) at exact screen sizes, walks the steps you list, compares against the design reference, and records screenshots, a GIF and a video. Evidence go into the PR through the code host, never into a branch. Requests that create real data are faked during checks, and an agent can never send them.

**Reference repos** are read-only sources of truth, like a design prototype. Each space gets a copy. When a reference changes, one card asks you to double-check.

## Dashboards

A project can have dashboards built from its MCP servers. The engine refreshes them with read-only calls you confirmed, and spends no AI tokens doing it. See [Dashboards](dashboards.md).
