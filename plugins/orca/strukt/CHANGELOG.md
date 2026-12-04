# Changelog

What changed in each version of the Strukt plugin for Orca, newest first. A release that asks Orca for new access says so first, since every user approves it again.

## 0.2.1

- **Less access.** Strukt no longer asks for its own plugin storage, which it never used. Nothing new to approve.
- **No publisher in the manifest.** Orca takes it from the repo's owner, so the install name stays `ianwelerson.strukt`.
- **What it runs, on its page.** The README says what each access is for, what the plugin runs on your Mac and what it sends over the network.

## 0.2.0

- **Listed in Orca’s plugin directory.** The same plugin as 0.2.0-alpha.2, with a plain version number, which the directory needs. It’s still an alpha.

## 0.2.0-alpha.2

- **Where memory goes** shows each part's tooltip beside the pointer, not at the top of the panel.
- **Starts before a meeting** go one minute apart, so memory is read again between them.
- **Orca’s plugin page.** An icon, a cover and screenshots, with alt text, and links to the docs and the repo.
- **Alpha, in its description.** The plugin page says it's an alpha and that feedback goes to the repo's issues.
- **Have the agent open it** isn't offered again while the agent opens the draft PR. The card says the agent is on it, and moves on within seconds of the PR opening instead of a minute.
- **Adds itself** starts on the project of the workspace in focus, like New brief.
- **Removing a schedule asks first,** with Keep and Remove, like removing a Queued item.
- **Change workflow** preselects a workflow only when there is one other, so the list never looks like it shows the current one.
- **Wording.** The workflow preview says "When the workspace starts", the Standup no longer repeats a workspace's name after "waits on you", and two messages read right ("Use 5 minutes or more", "before the queue starts it").

## 0.2.0-alpha.1

Needs Orca 1.4.280 or later.

- **The board opens in a repo.** With no workspace in focus, it opens in a workspace of a git project, never in Orca's home folder.
- **Hidden projects stay hidden** on the Workspaces tab.
- **The Workflows tab** lists what each phase must pass, and its footer names the phases Fast mode skips.
- **Today.** A new first tab on the board, off until you turn it on in Settings, Plugins, Strukt: the day's headline, your meetings with what each is about, what needs you, review requests and failing checks. A short Today section in the sidebar panel shows what's next.
- **The Today tab, laid out like Home's Today on the Mac.** A welcome, setup cards with Hide, the next meeting, today's calendar and First up.
- **Your name.** An optional setting. With it, Today greets you by name.
- **A plan you approve.** Strukt fits what needs you into your free time and offers to start Queued items before meetings of 30 minutes or more. Nothing starts until you press **Approve**, and then each one starts at its time only when memory and a work slot allow. A start that waits says why.
- **Meetings.** **Prep** shows the tickets, pull requests and workspaces a meeting links to. **Join** opens its link. Paste your notes after it, and action items become ticket drafts that **Create** files in Linear or as a GitHub issue after you confirm.
- **Meeting alerts.** One plain notification a few minutes before each meeting you accepted.
- **Reviews and checks.** Review requests and failing checks on your pull requests and default branches, each one click from a Queued brief or, after you confirm, a workspace started now. A failing check's brief quotes the end of its log.
- **Standup.** Done, In progress, Blocked and Next since your last work day, as plain text, Markdown or chat bullets, to copy. Nothing posts.
- **Your calendar address** stays in Orca's encrypted plugin secrets.
- **Every requirement runs.** The code review and the preview check run as check agents: a second agent in the workspace that only reads, in a terminal you can see. What they find goes to the workspace's agent, and they run again on its fix. The preview check opens the preview in Orca's browser at each screen size and compares it with your design reference. The PR's description, its screenshots and the wrap-up note on the ticket are checked too. Set the preview with `verify.previewUrl` in `.strukt/project.json` (ADR 0076).
- **Open PR moves on once the draft PR is open,** and **Have the agent open it** asks the agent to open it.
- **Only the workspace's own agent moves its workflow.** A dashboard's Change with AI in a followed workspace no longer asks you to approve a plan.
- **An agent that stops to ask shows in Needs you.** When it ends a turn in Implement without a commit, Strukt says so and offers **Open the workspace**, instead of waiting quietly.
- **After Strukt restarts** (an update or Orca restarting), each workspace knows its agent again at once, instead of reading Not started until the agent next changes state.
- **Adds itself** names the project, not its id.
- **Started from the queue** says when a brief's workspace was removed.
- **Free memory is what macOS counts as available,** including compressed memory and file cache it can reclaim. Queued work now starts on its own on Macs where the old count kept memory Tight.

## 0.1.3

- **The next step reaches the agent.** Orca lets Strukt type only into the workspace you have open. Approve the plan and Finish this phase now open the workspace first. A step that can't go yet waits, shows in Needs you with **Open the workspace**, and goes as soon as you open it.
- **Assigned to you** shows an item again as soon as you remove it from the queue.
- **Memory levels** say what Tight and Critical mean: memory stays at that level until it is clearly back, so it doesn't flap.
- **Per project** says the limit is shared through the repo with everyone on the project.

## 0.1.2

Needs Orca 1.4.274 or later.

- **The Strukt mark** is the panel's icon in Orca's sidebar, drawn in the theme's colors like Orca's own icons.
- **Tooltips** sit next to the ? you point at, wherever it is in the panel.

## 0.1.1

- **Needs you** has the same line under its title as Working, on the Now tab and on the board.
- **AI review and preview requirements** say they run in Strukt for Mac.

## 0.1.0

The first release. It asks Orca for its own encrypted secrets, to keep a Linear API key.

- **The queue.** Briefs start as workspaces when memory and a work slot allow, in your order. Each one can wait for other items or workspaces, has a size (guessed from its words, or yours) and can be paused on its own. Each project can have its own limit without holding up the others. A workspace built on a branch that merged moves onto its base after you confirm.
- **Assigned to you.** GitHub issues (through `gh`) and Linear issues (with an API key in Orca's encrypted storage) offered to the queue, and briefs that add themselves on a schedule or when an item is assigned to you.
- **Workspaces.** Every Orca workspace by project. Followed ones move through their project's workflow, with Large, Fast and Change workflow.
- **Workflows.** Strukt's phases and requirements, from the repo's `.strukt/workflows/`, with the checks command run on the exact commit before an agent pushes.
- **Memory.** Strukt's governor on this Mac's memory, read with tools that come with macOS. Act on pressure is off until you turn it on.
- **Strukt in a bot.** An Orca bot can read Strukt and ask it to queue, start or pause work, each ask confirmed by you.
- **The board.** Now, Workspaces, Queued, Workflows and Memory, in a full-size tab (⌘⌥B).
