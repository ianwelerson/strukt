# Screens

Every screen in Strukt, what it shows and what you can do there. Words in **bold** are the app's own labels. For what each setting does, see the [settings reference](reference/settings.md). For keys, see [keyboard shortcuts](reference/shortcuts.md).

## The window

A thin title row runs across the top of the window: the window controls, the button that folds the sidebar (⌘B) and **Search** (⌘K) in the middle. In a development build, a **Preview** pill sits at its right. Under it, each screen has one bar: its title on the left, its view switch in the middle (Overview, Chat and Dashboards on Home, a space's Overview, AI and Editor, and so on) and its actions on the right, with the main one last.

The sidebar starts with **Home**, **Work**, **Code Review**, **Skills** and **MCP** (the ones whose feature is on), then **Spaces**. Its foot holds icons: **Activity** on the left, **History** (archived spaces) and **Settings** on the right. On Settings only History and Settings stay. **Help** (⌘?) sits at the right of the title row. A feature that is off leaves no gap. Add a project is in Settings › Setup and health, the switcher and Settings › Projects. Home shows how many spaces need you, Work how many items are queued, Code Review how many PRs wait for you.

Under **Spaces**, the two buttons group spaces by project or by state, and **+** starts a new space. With more than one project, click **Spaces** to show one project's spaces only, and their rows leave out the project's name. The **×** beside it shows every project again. By project, each project's row opens its page and its chevron folds its spaces. By state, spaces sit under **Needs you** (with sign-in failed, a failed setup and a PR closed without merging, since you decide what comes next: reopen it, start over or archive), **Working** (with setting up), **In review** (every open PR state), **Paused** (for memory, for usage and offline) and **Done**, each with a count. Click a header to fold its group.

Each space row starts with its state's icon, one shape per state: **Needs you**, **Working**, **Paused for memory**, **Paused for usage**, **Sign-in failed**, **Offline**, **Setting up**, **Setup failed**, **Check the branch**, **Draft PR**, **PR open**, **PR approved**, **Changes requested**, **Closed** and **Merged**. A space in review says what its PR says as Strukt last checked it: a draft, open, approved, changes requested, or closed without merging. A closed PR counts under **Needs you** on the sidebar, Home and the status bar, still saying **PR #N closed**. Then its title, a small flag for a priority space and a count when it needs you. The second line is a small track of its five steps (plan, build, checks, review and the PR) and its state in words, with its project when grouped by state. When the space's agent keeps a status line (one short line on where the work stands), the row shows that line in place of a plain **Working** or **Needs you**. A PR, a setup or a pause keeps its own words. You can set it yourself with `strukt spaces set-status-line`. The row of the space you are on scrolls into view. While the engine is stopped, working and setting-up rows say **Waits for the engine**, the others say what they were as of the last time the engine answered (**As of 14:52, PR open**), and no row shows a count or a moving mark. The folded rail's labels say the same.

Below 1,180 px the sidebar folds to the rail on every screen: the views, then each open space by its initials on its project's color, with its state's mark (the tooltip names it), then the footer icons. ⌘B opens the full sidebar again. ⌘. turns on focus mode, which hides the sidebar and a space's side panel and keeps the bar, the row and the status bar. Move to the left edge to peek the sidebar in. F6 and ⇧F6 move between the title row, the sidebar, the bar, a space's row, the content, the side panel and the status bar. Settings › Appearance › **Sidebar** hides views you don't open from the sidebar: a hidden view keeps running and still opens from the switcher, its shortcut and links. Right-click a view for **Hide from sidebar**, with **Undo** right after, or **Sidebar settings**. The sidebar keeps at least one view. Right-click a project for **New space**, **Pin to the top** and **Hide spaces**.

Notices like **Undo** rise from the bottom center, just above the status bar.

### Status bar

Along the bottom. On the left: how many spaces need you, then in a space its branch and the editor's problems and cursor position, then what Strukt is doing in the background: installing editor extensions, connecting, sample data, queue paused, and with Travel mode **Low bandwidth** or **Offline** and the Outbox. On the right:

- **Memory … free**: free memory on this Mac, colored when it is tight or worse.
- **N of 4 running**: spaces working or setting up, and how many may run at once, with “queue paused” when you paused it and “pacing off” when Pace work by memory is off.
- **Engine running**: whether the background engine is connected.
- **AI today …**: AI usage today across Home, spaces, Code Review and Strukt itself, estimated at API list prices, the same figure as Activity's tile. Signed in through the Claude CLI, it shows "≈" and your plan's tightest limit ("5-hour 42%"): what the work would cost at API prices, since your plan isn't billed per call. Hidden when **Show estimated cost** is off.
- **Update ready** when an update has downloaded: it restarts to install it.

While the engine is stopped, memory, running and AI today read “–” and Needs you goes. **Needs you** opens Home's Overview, and the other items open Activity. Every count here is the same one the sidebar, the switcher, Home's Overview, Activity and Work show.

### Switcher

⌘K finds any space, view, Work item or review by its words and opens it. A space shows its project, its ticket and its status line. Spaces that need you come first (a failed setup with them), then the ones working. Work items and reviews show once you type: a Work item opens in Work, a review in Code Review. ⌃1 to ⌃9 jump straight to the first nine spaces.

### Needs you

What needs a decision from you, from every space. Cards show inline in each space's timeline and together in Home's Overview. A count shows on the sidebar row, the Dock icon and the menu-bar item: it counts spaces asking, not cards. Each card says what it is, what to do and what's recommended. See [Needs you](concepts.md#needs-you).

## Home

Home opens on its Overview. The switch at the header's right moves between **Overview**, **Chat** and **Dashboards**.

**Chat**: talk to Home in the composer. **@** adds a space, a project or a source file to the message. Home's answers show cards: **Ready to create** for work it proposes (name, project, base, workflow, **Approvals** and the brief, each changeable before you start it), confirmation cards for anything that changes something, and live tiles for spaces it started. For setup, Home and the project chats show a card instead of steps, and nothing changes until you confirm it: **Add an MCP server** and a server's key, **Link a tracker** (a connected tracker and its team, for a project), **Model for this chat** (this chat only, Settings keep the default), **Map a tracker** for an MCP server, and **Create ticket**, which opens the Create ticket dialog filled in. The chapter bar shows which chapter you're in. **New chapter** starts one, with the handover Home writes for you to edit and what to carry over (Home memory is always kept, and you choose whether to carry open to-dos and the last 5 messages). The Memory panel lists **Home memory and open to-dos**: what Home remembers about you, your projects and your rules, which you can add to, edit and remove, and when it starts a new chapter.

**Overview**: all projects, spaces, inbox and queue. A row of vitals (what needs you, what is working and in review, free memory, how many of the run slots are running and, with **Show estimated cost** on, AI today), then **Needs you**, **Spaces today**, the **Morning brief** and **Queued**. Spaces today gives each open space a lane across the day, from 9:00 (or the last eight hours once it is late) to 17:00 or later: green while it worked, yellow while it needed you, blue in review and striped orange while paused for memory, with a line at now and its state at the end. A lane opens its space. The Morning brief shows the one Home wrote today, when it wrote it and what waits on you now, with **Ask Home about it**. The vital counts the spaces that need you, the same number as the sidebar and the status bar. Needs you groups its items under **From your spaces**, **Reviews**, **Work** and **Home and projects**, three each with **Show N more**, and each button goes straight to its item. When nothing waits in the queue, **Add to queue** writes a brief. **Create ticket** and **New space** in the header start one by hand. The chat button beside them puts Home's chat in the side column, in place of the brief and the queue, and its corner button opens the full Chat.

### Today

With **Today** on (Settings › Features), Home's Overview opens on your day, top to bottom:

- **The welcome**: the date, a large greeting with your name when you set one, and one line on your day (meetings, time to focus, what needs you). Under it, the item you picked yesterday with **Start it**, what happened overnight, and notes when you're offline or in focus. **Focus for 50 min** and **End the day** sit at its right.
- **Ready to end the day?**: after **End the day at**, a card with **End the day**.
- **Setup cards**: what Today still needs, like **Connect your calendar**, **Your calendar isn't syncing** or **See who mentions you**. Each has the step to fix it and **Hide**. Hidden cards come back from Settings › Today.
- **Next meeting**, or **In a meeting** while one is on: what it's about, **Join**, **Prep notes**, and for a standup **Write my update**, which drafts Yesterday, Today and Needs help to copy.
- **Today's calendar**: your meetings, blocked time and the free time between them, plus the agent starts Strukt suggests before long meetings. **Approve…** asks before any start, and **Take out** drops one.
- **First up**: the top five items that need you, with **Snooze** and **Open**.
- **Queued** and **Mentions**, then **Everything else**: the vitals, Needs you and Spaces today.

At 1,000 px it is one column: the meeting, First up, then the calendar.

[Today](today.md) has the details.

## Work

**Your queue: briefs you write and items assigned to you.**

- **Show items from**: one chip per connected tracker. **Filter by project** and **Filter by title or key** narrow the board. With a project picked, each chip counts that project's items and Scheduled lists only its briefs.
- **Refresh** fetches from every tracker now (R) and shows how old the data is.
- **Run at once**: Auto or Fixed in a dropdown, and under it the number that mode uses (Auto's ceiling or Fixed's count), how many slots are in use, and **Start queued work**, which you turn off to hold new starts.
- The board: **Todo**, **Queued**, **In progress**, **In review** and **Done**. Rows show the provider's logo, key, title, project, status, estimate, “↳ after” for a dependency, and a suggested status move to confirm. Drag to reorder the queue.
- On an item: **Start now**, **Set up and wait**, depends on, instructions, open in the tracker.
- A tracker item's dialog shows its **priority**, who it's assigned to and **Rename**, when its tracker can change them from Strukt (Linear, or an MCP tracker with a matching tool). Each one asks first: **Change to Urgent**, **Assign to Sam** or **Rename in Linear** sends it, and **Keep** changes nothing. Strukt reads the item back after. Someone the tracker doesn't list is refused before anything is sent, and an item you give away leaves your Work. A space's agent can ask for the same changes to its own ticket, with an approval card in the space's **Needs you**.

**Add to queue** (⌃⌘⇧N, or **Add to queue** in the header) writes a brief or picks a tracker item, and asks: project, environment (the suggested one is marked), **Editor** or **AI** mode, **Normal** or **Fast**, **Ask me** or **Choose for me**, **Approvals** (the project's default is marked), what it depends on and when to start, and the instructions. Briefs take attachments. With **Set up and wait**, the agent explains how it would do the work and waits for your reply before it changes anything.

Under the queue's cards, **Scheduled** lists briefs that add themselves to the queue: every few minutes (5 at least), on a cron line in local time, or when something happens (a PR merges or closes, its checks fail, a review is asked of you, a ticket is assigned to you or comes back). Each shows when it adds itself, its project, the next time, why it last added nothing (**Skipped:** …), **Run now**, which adds it now, its switch and **Remove** (it asks first). **Add** schedules one. A queued item a schedule added carries a **Scheduled** mark. Nothing starts on its own: the brief waits its turn like one you added. Settings › Work and queue › Scheduled briefs turns them all off and sets how many each may add a day.

## Code Review

The header says when the list last synced. **Check for PRs** fetches the PRs waiting for you now, and **Review a PR by link** adds a PR you aren't assigned to.

Left: the PRs waiting for your review, with the code host, repo and project, author, size, pre-review verdict and age. When nothing is waiting, it says so and offers **Review a PR by link**. When no code host is connected, Code Review says so, with **Use my GitHub CLI login** and **Other ways to connect**.

Right: the PR's header with its branch, size, checks and checkout. Its actions: **Update checkout** fetches the PR's latest commits into its checkout, then one main action that fits where the review is (**Review with AI**, **Post review**, or **Open on** the host once posted), and **More** with **Open on** the host, **Review again with AI**, **Pre-review with a small model**, **Post as comment…**, **Request changes…**, **Approve…** and **Hide…**. Hide asks first and names the checkout it removes and its size. The PR comes back when you're asked to review it again. The tabs:

- **Overview**: **Review with AI**, and the report: the overall call, what is solid, **Findings** (F1, F2…), small notes and what it checked. It says so when the PR changed after the review. A finding's line opens in the editor of a space on the PR's branch, or in **Files** at that line.
- **Files**: each changed file with its folder and how many you've viewed, and its diff, **Side by side** or **Inline**, with the host's threads. Click a line number to add a comment. **Ask about this** sends a hunk or a file to the chat.
- **Chat**: the review chat. It is **Read-only**. Tests run in the checkout only when you allow it on this PR.
- **Draft review**: the AI's verdict and summary, then **Findings and comments** grouped **By file** or **By severity**. Each finding shows its line link, its text and the comment that posts with it, with **Edit**, **Drop** and **Keep**. A finding with no line goes into the general comment when you keep it. On the side: the **General comment**, **What gets posted** (which PR, branch and commit, the general comment and how many line comments), and **Post as comment**, **Request changes** and **Approve**. Each one opens a confirm that shows the PR, branch, commit, the general comment and every line comment before anything posts. Approving never merges. Merging stays yours on the code host.

Each tab shows grey placeholders while it loads, and says what is missing with one thing to do when it is empty.

## Spaces

A space opens with its bar and one row under it. The bar: its project, its name and its state (**Needs you**, **Working**, **Paused for memory** and so on), the view switch in the middle (**Overview**, ⌃⌘O, then **AI** and **Editor**, ⌃⌘A, and only Overview and AI for a Vibe coder), then **Review** (runs the AI review of the space's changes and shows it on the Overview), **Open a draft PR**, **Mark ready…**, or **New PR** once its PR merged, when the work gets there, **Terminal** (⌃⌘T, shows or hides the space's terminal dock, hidden for a Vibe coder), a button that shows or hides the side panel, and **More** with **Editor settings** (on the Editor tab), **Rename**, **Link a ticket**, **Mark as priority** (or **Remove priority**), **Create a ticket** and **Archive** (or **Restore**). **Mark ready…** says what still stands in the way beside it (CI, the AI review, open comments) and becomes the main button once nothing does. It always asks first. The row, the same in every view: a small track of its five steps, the current step and “Step 2 of 5”, its ticket (**Link ticket** when it has none) and when it started. The branch is in the status bar, with the first local URL the space serves, which opens it. A priority space shows a flag next to its state, which removes the priority when clicked. A space whose terminals use a lot of memory shows a memory mark in its sidebar row, and its **Overview** says what runs in them under **Running here**, with **Open terminal** and **Stop terminals** (it asks first). For a Vibe coder, Running here says **Your app is running at localhost:…** with **Stop the app…**, which asks first. A space whose git hooks won't run (its hooks folder, like `.husky/_`, is missing) says so at the top of its **Overview**, with **Set up hooks**.

The **side panel** has tabs: **AI**, **Changes** and **Checks** in Editor, opening on AI, and **Changes** and **Checks** in AI, opening on Changes. Checks shows the review, the PR and its checks. While a diff is open over the chat, the panel shows Checks. Below 1,180 px the panel is closed and opens as a sheet over the content: Esc or a click outside it closes it, and it stops above the composer.

The **terminal dock** sits at the bottom of the space in every view, under the Overview, the chat or the editor. Drag its top edge to size it. Its tabs are the space's terminals, with a dot on one that runs something. **+** opens another, and **Hide** folds the dock away without stopping anything. Closing a tab that runs something asks “Close this terminal?” and names what runs, since closing stops it. When the last terminal ends, the dock goes away.

**Create a ticket** files a new ticket in a tracker you connected: Linear, or an MCP server mapped as a tracker with a create tool. Pick the tracker and its team or project (the project's own comes first), write the title and description, pick labels, then **Review ticket** shows what goes where before **Create ticket** sends it. The new ticket is linked to the space. In the editor, **Strukt: Create ticket** (in the editor's context menu and the command palette) opens the same dialog with the code you selected in the description. **Create ticket** in Work's header and on Home's Overview opens it too, and so does a chat's **Create ticket** card, with the title and description written from the conversation. With no tracker that can create tickets, it says so and offers **Connect a tracker**.

### Editor mode

VS Code's workbench, with Strukt's layout around it: an activity bar and side panel (explorer, search, source control and extensions), the editor in the middle, the bottom panel (Problems, Run and Agent log) and the AI panel on the right. Lines the AI changed show **Keep**, **Revert** and **Ask why** between the lines. When a turn ends with changes, its “Turn N changes” tab opens. Source Control shows one repository, the space's, named by its title with its branch beside it, and **AI changes** below it. Commit works as in VS Code. Push, Publish and Sync go through Strukt: **Open a draft PR** when the space has none (the checks run first), else the space's **Overview**, where the PR is. Switching to a space puts the keys in its editor, unless you are typing in the AI box. When the app opens on a space, the keys stay with the app (so ⌘K opens the switcher) until you click or type, even though the editor tries to take them as it loads. The editor's messages (a file that didn't save, an extension asking something) show as Strukt's notices at the editor's bottom right, with their buttons, and its status line (fetching, indexing) shows there too. Prompts Strukt handles itself, like publishing a branch or recommended extensions, are left out. Menus, the command palette, hovers and fields in the editor take Strukt's colors and corners. **Open in editor** on a file in the AI tab opens the editor on that file.

### AI mode

The AI timeline and composer in the center, with phase progress and the chapter bar. On the right, **Changes**: the files the AI changed this turn and overall. A file opens as a diff over the chat with **Keep** and **Revert…** for the file and for each change, **Ask about this** and **Open in editor**. Under the list, **Keep all** and **Revert all AI changes…**. Every revert asks first and leaves your own edits.

When the project's editor is off, the space shows only AI mode. The **Editor** tab is greyed out, the chapter bar says **Editor off for this project** with **Open settings**, and a file the AI names opens in the Changes view. **Open in editor**, **Open editor** and **Take over** are hidden. Take over shows only while the session is idle and the space has terminals, never for a Vibe coder or after a sign-in failed.

### The AI panel

The same timeline in both modes:

- While the agent works, the **Working** row shows what it is doing now, how many steps it took and for how long. Open it to follow this turn's steps live: each command, file or tool with the first line of what it returned, failures in red, the step still running, and what the model thought when the provider shares it. It starts closed. When the turn ends, its steps fold into one line between the messages. Open that line to see what the agent did and a summary of what it thought. A subagent's steps sit under the step that started it, and an edit's **+ −** counts open the change. Cards (questions, approvals, to-dos) show inline, including questions an MCP server asks you mid-call.
- A file the agent read or wrote opens in the editor: click it in the steps, or where the message names it as code. A tool that answers with one of the space's files (an MCP tool's report, say) opens that file too.
- The composer picks the model, attaches files, runs `/` commands (the repo's, yours, Strukt's and the provider's own), shows the space's approval level with a shield chip (**Ask often**, **Ask for risky** or **Don't ask**, a menu to change it, see [Approvals](concepts.md#approvals)) and mentions other spaces with **@**. The context ring shows how full the session is. Every chat (a space's, Home's, a project's, the dashboard builder's, Code Review's and the read-only Ask boxes) uses the same composer: the provider, model and effort menu first, then that chat's own chips, then the context ring and Send, all in one row. In a narrow panel the provider's name, the note and the word "context" drop first, and when the chips still don't fit beside it the model and effort menu hides until there is room again. Settings › AI and Settings › Code Review choose a model with the same menu.
- A message you send mid-turn queues until the turn ends. **Send now** (⌥↩) hands it to the running turn, and only **Stop** ends a turn. In Home, a project's chat and the dashboard builder, Stop answers within a couple of seconds even when the AI can't, and a turn whose connection dropped and didn't pick up ends with an error. Send your message again to retry.
- **Edit and resend** (the pencil beside one of your messages, between turns) opens your text to change, with **Cancel** and **Send again**. The AI goes on from just before that message, as if the rest never happened. What came after folds under **Show the earlier attempt**, still readable. Files stay as they are: when those turns changed files, **Revert these turns' changes…** asks first (**Revert the AI's changes from turn 4?**, with each file and "Turn 4 lines only"), then puts back what the AI changed there, leaving lines you edited since and the changes from later turns. **Undo** stays for 10 seconds after. Nothing reverts by itself.
- After a turn, the AI may suggest your next message above the box. A click puts it in the box for you to change or send. Nothing sends by itself. Settings › AI › **Suggest a next message** turns it off.
- The AI doesn't add itself as co-author of its commits (no Co-Authored-By line) or credit itself in PR descriptions. Settings › AI › **Add the AI as co-author of its commits** turns it on, for the app or one project.
- **Ask about this** tabs (up to four) ask a read-only copy of the session.
- **Take over** opens the session in a terminal. **Hand back** returns it.
- **Start a new chapter**, **Compact**, and old chapters with **Read it**, **Ask about it** and **Use as source**.

### Overview

⌃⌘O, or **Overview** on the view switch. Everything about the space on one page, so you don't read the chat to know where it stands. ⌃⌘P opens it when the space has a PR.

- At the top: the project, ticket, base branch, environment, PR and ports, with **Space settings** for the settings this space has of its own.
- **Waiting on you**: the questions and approvals the agent asked, answered right there. **Open the conversation** goes to AI mode.
- **Tasks**: the agent's own to-do list as it last wrote it, with how many are done.
- **Where it stands**: **Now**, what it **Waits on** and what comes **Next**, the branch with how far ahead and behind it is, the workflow's phases and requirements, and the buttons the next step needs.
- Cards for **Local checks**, the **AI review**'s findings, the **Pull request** with its CI checks, the **Preview check**, the PR's **Comments** (click a comment's file to open it at its line) and **Ready to merge?**. **Open a draft PR** and **Mark ready** confirm first. For a project with no checks, the Pull request card says “No checks set for this project. Push and open the PR yourself when it's ready.” with **Set up checks**, and adds **Push** (or **Push newer commits** once the PR is open), which confirms first.
- On the side: the **Timeline** of what happened (checks, PRs, chapters, and when the engine paused or resumed something to free memory), what is **Running here** and its memory (with the local URLs the space serves, each with **Open**), **Usage today** (this space's, with **All AI usage** for the whole app's), and the **Context** the space uses (references and skills).

## Project page

Click a project in the sidebar. The header has **New space** and **Project settings**, and four tabs.

### Overview

Usage for **7 days** or **30 days**: cost and tokens by day, estimated at list prices (with a bar for this month against the project's budget when it has one), **By model** and **By space**, with **Project setup** (its chat and dashboard builder) and what **Ran on its own** (dashboard refreshes). Then the project's spaces by state, environments, workflow, **Editor** (**Auto**, **On** or **Off**, the languages found in the project's files and what the editor does for each, see [When the editor is off](concepts.md#when-the-editor-is-off)), **About** (notes for agents), **References**, **Skills in the repo**, what **Home remembers** about the project, its integrations, and **Saved in the repo**: whether the `.strukt/` config on this Mac matches the repo.

### Chat

The project chat: Home scoped to this project, with the same cards. See [Project chat](concepts.md#project-chat).

### Dashboards

The project's dashboards. See [Dashboards](dashboards.md).

### Connections

The project's MCP servers: **Connected**, one row each (name, where it runs, state, tool count) with **Edit** and **Remove**, details opening under the row, **In the repo, waiting for you** (servers a teammate defined in `.strukt/mcp.json`, each with **Review and connect** or **Not for me**), **Recommended for** the project (from the repo's files and the MCP Registry), and **From the app**: servers added for every project in Settings › Connections (**Add one in Settings** when there are none). A project can turn any server off for itself. See [MCP servers](mcp.md).

## Project config

**Project settings** on the project page, or a project in **Settings › Projects**. Rows a project sets show the override badges described in [Layered settings](concepts.md#layered-settings).

### Repository

Name, logo, folder, app folder (in a monorepo), code host, remote and default branch.

The logo starts as the icon Strukt found in the repo (a favicon), or a letter. **Choose image…** opens in the repo. An image you pick there is used where it is, by its path. One from elsewhere is copied into `.strukt/icons/`. **Images in the repo** lists the ones named like a logo or favicon: click one to use it. Either way the path is saved in the project's file in `.strukt/`, so a teammate who adds the repo gets the same logo. **Use the detected icon**, under **Choose image…**, goes back. If the image you picked is gone from the repo, the detected icon shows and the row says so.

Under it, a line says whether the logo is in the config space yet: **Add to the config space** (or **Start a config space**) asks first, then copies the files there. Once they are in it, the line names the config space and its PR, with **Open the space**.

### Work items

Trackers, with key prefixes and matching words that route items to this project, and the status mapping (work started, ready for review, merged).

### Environments

Main and the others. Each has a base branch, a workflow, **Use for new items** and **Long-lived**, plus URLs, preview template, notes and matching words.

### References

Reference repos and sites: kind, name, address and role (source, target, context or compare).

### Workflow

What a workflow is, and the one this project's new spaces follow: its steps in order, when each starts, what it does and the requirements that must pass before the next. The tag says whether it is **The app's workflow** or **Custom for this project**.

**Customize for this project** starts from a copy of the app's workflow. Pick each step's type, name your own steps, add instructions for the AI, turn requirements on or off, and add, remove or move steps. The preview beside it follows every change, and **View as file** shows the file it is saved as. A problem shows next to its field, and Save waits until there are none. A project that keeps its settings in the repo saves it in `.strukt/workflows/`, with **Add to the config space** to commit it. **Reset to the app's** asks first, then removes the project's own.

When a pull or a branch switch deletes a workflow's file from the repo, Strukt removes that workflow once the repo has settled. Spaces already on it keep it until they finish. If it was the project's workflow, new spaces use the app's. A card in Needs you and on this tab says so, with **Make a new workflow from it**, which opens the editor with its steps as a new workflow, and **Dismiss**. While the project's settings still name the removed workflow, **Use the app's**, on the card or on the workflow above, clears that choice. When the project keeps its settings in the repo, that changes `project.json`, and **Add to the config space** shows under it.

**Other workflows** picks the workflow for new spaces from all of them, and lists the project's other workflows with **Edit**, **Remove** and **New workflow**. The requirements' settings for this project follow.

### Each space

Files copied into each new space, setup and run commands, checks, and the default mode.

### Editor

**Use the editor**: **Auto**, **On** or **Off**, with the languages found in the project's files. In Auto, a note suggests **Turn the editor off** when none of them has editor tooling. **Dismiss** hides it for this project. Then the project's editor settings and keybindings, on top of yours.

### AI

**Project notes for the AI**, provider, automatic model choice, model, effort, effort for large items, **Approvals** for its new spaces, sub-agents, **Running spaces for this project** (up to the app's Run at once number) and the prompt additions.

### Pull request and checks

PR settings, how long to wait for CI, and the checks: the preview, pages and screen sizes with the allowed difference, files that need no visual check, the email for test sign-ups and calls that write real data.

### Saved in the repo

What's in the repo's `.strukt/` folder, file by file, and what stays on this Mac only. **View** opens a file: what it holds (servers, dashboard calls, workflow phases, environments, settings), the file itself with **Copy file**, and its changes on this Mac. Above the files, the repo's config space: what waits there, files changed in both places, and **Open the space**. **Add N files to the config space** (or **Start a config space with N files**) asks first, then copies the changes there. See [The config space](strukt-folder.md#the-config-space).

### Manage

**Where it is saved**, with how many changes aren't in the config space yet and **Add to the config space**, and **Export**.

**Remove…** removes the project from Strukt, never from disk or git. First it checks the main checkout and every space of the project:

- **Not committed**: changes in each checkout. A space's are saved in the repo when it is archived. The main checkout's stay in its folder.
- **Not on the remote**: local branches with commits no remote has. A space's branch has a checkbox, all picked to start with. **Push selected** asks first, then pushes each through the space's own push, after its checks pass on that commit. Each row then says **Pushed** or why it didn't go. Other branches say why they can't be pushed from here.
- **Stashes** in the repo, which stay there.

**Remove from Strukt** then archives each open space the same way **Archive** does (changes not committed are saved in the repo, branches stay, folders are removed) and forgets the project. Its cards in Needs you close too. The repo, its branches and its `.strukt/` stay as they are. Spaces that are still working have to be stopped first. `strukt projects remove-check` and `strukt projects remove --confirmed` do the same from the terminal.

## Activity

**Everything Strukt is doing on this Mac, live.** Tabs:

### Overview

The summary row (AI usage per provider, your time, this Mac's memory and swap, disk, the engine), **Run at once** with **Start queued work** and per-project limits, the Live flow (calls right now and in the last 15 minutes), the memory timeline (15 minutes to 24 hours), **Processes** per space with memory and CPU, **Events**, and with Today on, **Focus**: your focus time each day of the last week.

**AI today** opens the usage dialog. On a plan it shows the plan's name and its limits (5-hour, weekly and any per-model weekly limit it has) with how much is used and when each resets. With an API key it shows the cost estimate and the last rate limit reading. The dialog groups the cost the way your work is organized:

- **Home**: the Home chat and Home's dashboard builder.
- **Each project**: **Spaces** (each space's agent work), **Setup** (the dashboard builder, the project chat, repo settings, one row each) and **Ran on its own** (dashboard refreshes).
- **Code Review**: reviews, review chats and pre-reviews you start.
- **Strukt itself**: work Strukt runs on its own, like chapter titles, handovers, PR descriptions, automatic pre-reviews and tracker mapping.

**Who started it** splits the total into what you started and what ran on its own. **By model** lists tokens and cost per model. A model with no known price shows **Unknown price** and its tokens still count. A model on your Mac shows **Free on this Mac**.

With **Pace work by memory** off, the memory tile says “pacing off”, **Run at once** lists the spaces waiting for a slot in line order (a flag marks priority ones), and the Live flow names priority spaces and the ones waiting for a slot.

### Time

With the Time sheet feature: agent time per space and your time, by day (with a description per item to copy into a timesheet) and by project over 7 or 30 days.

### Disk

Real per-folder sizes, with clones shown as shared, and archiving unused folders.

### Logs

The daemon's log, filterable.

### Runs

Setup runs, local checks and CI runs, with their output.

## Skills

**Find and install agent skills.** **All**, **Recommended**, **Installed** and **Updates**, with a search box. Each skill is a card with its name and source, the actions in one row (**Preview**, **Install** with a menu of where to install it, and **More**), why it is recommended and what it does. A skill opens with its `SKILL.md` and source before you install it for you or for one project. **More › Not for harbor** stops a recommendation in that project, and the dismissed ones come back from **2 dismissed**. **Installed** lists them by scope, a section and card each, with updates. A scope with nothing installed is left out. See [Skills](concepts.md#skills).

## MCP

**Find, connect and manage MCP servers.** Laid out like Skills: **Discover**, **Recommended** and **Installed**, with a search box, and the installed servers at a glance beside the list.

- **Discover** searches the MCP Registry, official servers first. Each server is a card with its logo, its name with **Official** right after it, or who it runs through, what it runs and **Connect**. **Connect** opens a menu of where it goes (**web only** for each project, or **Globally**), then the same review as everywhere: the exact command or address, its keys and **Where**. A server you have shows **Connected globally** or **Connected in web** and **Manage**.
- **Recommended** lists servers for each project from its files, with the reason and the file: “Recommended because web uses Sentry”, then `apps/web`. **Connect…** uses the service's official server, or opens Discover on it when there is none. **More › Not for web** stops recommending it in that project only, with **Undo** right after. **2 dismissed** lists the ones you set aside, each with **Recommend again**.
- **Installed** lists servers by scope: **Global**, then each project that has some, a card each with its status, **What it gives you**, its keys and **Remove** in its menu. They are the same cards as in Settings › Connections.
- **Add MCP server** and **Add API source** at the top ask where first. **Add MCP server** starts with a search of the MCP Registry, then **Fill in** or **Paste from the docs**. See [MCP servers](mcp.md).

## Settings

⌘, or **Settings** in the sidebar. With the full sidebar, Settings takes it over: **Close settings** (Esc) goes back to where you were, **Search settings** finds a setting by name, then the sections and, under **Projects**, each project's settings. The sidebar's footer icons step aside while Settings is open, and each section's **Help** opens its part of the guide. Beside the rail the sections sit on the page. Sections: **Setup and health**, **Features**, **General**, **AI**, **Work and queue**, **Pull requests**, **Code Review**, **Memory**, **Time sheet**, **Travel**, **Prompts**, **Appearance**, **Editor**, **Connections**, **Projects** and **Advanced**. Sections of a feature that is off are hidden. **Help** next to a section's title opens its part of this guide. Every row is in the [settings reference](reference/settings.md).

- **Setup and health** shows what this Mac has. **Project folders** shows the **Default folder for new projects**, where new clones and new projects go, and **Also look for projects in**, more folders Strukt finds repos in: **Add folder…** and **Remove**. Nothing in them changes. **Change** on a row opens that one setting: the AI sign-in, the folder picker or **Connections**. **Git hooks** lists spaces whose hooks folder is missing, with **Set up hooks**. **Run setup again** runs the whole first-run setup.
- **AI** › **Approvals** sets what a new space's agent runs without asking: **Ask often**, **Ask for risky** (the default) or **Don't ask**, which confirms first. A project can set its own in its AI tab.
- **AI** › **Small calls** picks what writes titles, summaries and handovers: **The default agent**, or a text generator you turned on in **Connections** › **Experimental integrations** (OpenAI, OpenRouter, Ollama, LM Studio or an address you give). A chosen generator shows its **Address**, its **Model** as its endpoint lists it (**Read again** asks once more), its **API key** when it takes one (**Save key** puts it in the Keychain, **Forget key** removes it) and its **Price**: **Free on this Mac**, an estimate per million tokens from a public price list, or **Unknown price**. Choosing one that bills an account asks first. When it fails, the call goes to Claude while Claude is connected, and Activity shows both calls.
- **Appearance** sets the **Theme** for the app and every space's editor at once. **Change…** lists the installed themes, built in or from extensions, and searches Open VSX for more. Pick one and it applies right away. **Install…** asks before it installs a theme from Open VSX. While Strukt's default theme is in use, it offers the theme your VS Code uses (**Use it**, or **Install and use…** when its extension isn't here yet) and changes nothing in VS Code. **Keep Strukt's** stops the offer. A theme you choose stays when you import from VS Code later. With sample data it shows the theme and says it changes once Strukt is connected to its engine. **Sidebar** sets **Sidebar order** and a **Show** switch for each view in the sidebar. Hiding one only takes it out of the sidebar: it keeps running and opens from the switcher, its shortcut and links. A view whose feature is off in **Features** shows as off here, since off means hidden and idle. The sidebar keeps at least one view.
- **Editor**: **Use the editor** for every project (**Auto** by default), the import from VS Code (settings, keybindings, snippets, extensions) with a preview first, and your editor settings by level.
- **Connections** lists built-in providers (status, signed in with, since, last error) and MCP servers: **Connected through MCP**, **Recommended for your repos**, **Discover** and **Add an MCP server**.
- Every card in Connections has the same parts: logo, name and what it is, its status (with the menu beside it), a few facts, a row that opens the rest in a dialog when there is more, and its actions at the bottom. Sign-in forms, like a key to paste, open in a dialog too.
- **Claude accounts** in Connections adds Claude accounts besides the main one. **Add an account** asks for a name and how it signs in: **Claude plan** (**Connect Claude…** on its card, approved in your browser while signed in to that account. Once connected the card offers **Reconnect…** for a new token) or **API key** (its own: **Add its API key…** on its card opens a field, and the key is checked with Anthropic before it is saved). Each account keeps its sign-in in the Keychain and its own Claude Code folder in Strukt's data folder, where its sessions live. A session on one account can't read another account's folder or your own `~/.claude`. Once connected it shows as **Claude (name)** wherever you pick a provider: the default in Settings › AI, a project's AI settings or a space's composer. Usage and limits are counted per account. **Remove…** in its card's menu deletes its sign-in, its folder and its sessions after a confirm. An account's session can't be taken over in a terminal.
- **Outside agents** holds **Strukt as an MCP server**, off until you turn on **Let outside agents in** (the same switch as Advanced › **Strukt as an MCP server**). Its card gives the command to add to an outside agent, `strukt mcp-server serve`, with **Copy command**, and says what such an agent can do: list your spaces, read a space's timeline and AI conversation, see the local URLs it serves, and message it once you allow that in Needs you. Each call is kept in the engine's event log without its arguments, and **Lately** lists the agents that called most recently, with their number of calls and when they last called (`strukt mcp-server callers` lists them too).
- **Experimental integrations** at the bottom of Connections stays closed until you open it. **Allow experimental integrations** lets any of them run, then each card's **Turn on** asks first and names what isn't checked. **Add an ACP agent** adds an agent you installed that speaks the Agent Client Protocol: **Name**, **Program** (its full path or its name on your PATH), **Arguments**, **State folder** (its settings there stay read-only) and, if it takes one, **Key variable** and **Key** (kept in the Keychain). It starts off. Its card shows what it **Runs** and its gaps. **Details** opens its **State folder** and key. **Check** starts it under the sandbox and shows its name, version and how it **Signs in with**, without spending tokens. **Sign in** appears for a sign-in that runs in a terminal: a confirm names the command and says it runs outside Strukt's sandbox, then **Open Terminal** runs it there. **Remove…** in its card's menu turns it off and forgets it and its key after a confirm. **Jira** connects your Jira Cloud issues as a tracker once it is on: **Connect** on its card asks for your **Site** (like `https://your-team.atlassian.net`), the **Email** of your Atlassian account and an **API token** you make in your Atlassian account's security settings. All three go to the Keychain, and Strukt checks them by asking Jira who you are. Its issues then show in Work next to Linear's. Moving an issue uses the transitions its workflow allows from where it is. When the workflow has no way to the status you picked, Strukt says where the issue can go and changes nothing. **Disconnect** forgets the token, site and email after a confirm. Jira is experimental: it passes the tracker checks against a fake Jira, not yet against a real site. **Codex** runs the Codex CLI you installed. Once it is on, **Save key…** on its card puts an OpenAI API key in the Keychain, and Strukt hands it to Codex when a chat starts. Without a key it uses the sign-in Codex's own CLI keeps.
- Each section groups its settings under a title. Numbers have **−** and **+** on either side and take typing too: the arrow keys step (Shift for ten), Enter saves. Prompts and instructions are Markdown, with **Edit** and **Preview** above the text.
- **Pull requests** › **Workflow** shows the app's workflow step by step. **Customize** a built-in one to make your own copy, or **Edit** and **Remove** your own, in the same editor as a project's.
- **Pull requests** › **PR description** and **Code Review** › **Review prompt** show the built-in prompt Strukt uses, ready to change. The review prompt is used by Review with AI and by the review requirement in spaces. **Reset to default** brings it back after a confirm. Staying read-only and the report's format are always built in, and **Prompts** adds to either one.
- **Advanced**: the engine's status with **Show logs** and **Restart the engine** (it asks first when work is running), the **strukt command** link at `~/.local/bin/strukt` (**Link…** or **Unlink…**, after a confirm), **Updates** (**Check now**, then **Restart to update** once a newer version is ready, with a short notice in a test build that it was checked against the download site's checksum. **Download the update** when this copy can't replace itself, with the reason. **What's new** for this version's notes), **Export settings**, **Import settings** (each difference first), **Dev preview mode** and **Reset settings**.
- **About**, the last section: the app icon, name and version, who made Strukt (the link opens in your browser), **Open strukt.app**, **What's new** for this version, **Show the license** and **Show the notices** for the open-source packages Strukt includes. The license and the notices come with the app and open in Strukt.

## Help

⌘? or **Help** at the right of the title row. This guide, bundled with the app so it matches your version and works offline. **Contents** on the left lists every page with its own icon, and the open page's sections under it. A new page fades in at its top. **Search the guide** finds a section by its words. Links to other pages open here. Links to the web open in your browser.

Many screens link to their page: each Settings section has **Help** next to its title, and the project page's header has **Help** for the tab you're on (dashboards and connections open their guides).

## Dialogs

- **Set up Strukt**: first-run setup. See [Getting started](getting-started.md).
- **What's new in Strukt …**: the release notes of the version you run. It opens by itself once, on the first launch after an update or after you install a newer build, and again from Settings › Advanced › Updates or Settings › About. The notes come from the update when Strukt downloaded it, and from the changelog bundled with the app otherwise.
- **Add a project**: Repository, Projects, Commands, Environments, Review. **Which repository?** is one search over the repos on this Mac (your code folder, the other folders in **Also look for projects in**, each one level deep, the repos next to the projects you added, and repos already added), grouped by the folder they are in when there is more than one, and every repo you can reach on GitHub: yours, your organizations' and ones shared with you. Type a name or owner, or paste any repo's link or `owner/name`. Arrows move, Enter picks, Escape closes the list. Picking closes the list and fills the field. A repo on this Mac is read where it is. One that isn't says **Not on this Mac yet.** and where it goes. **Where** changes that: your other project folders, or **Choose a folder…**. **Clone and continue** clones it and moves on. With no code folder yet, **Choose a code folder…** sets it right there. **Choose a folder…** beside the search takes a repo anywhere else. When a clone fails, it says why, shows the command to run yourself and **Choose a folder…**, and **Clone again** tries again. Environments is a step only when the repo has a long-lived branch. **Start a new app instead** opens Create a new project.
- **Create a new project**: Starter, Questions, Create, Commands, Code host, Repo settings. Repo settings is left out after **Not now**. It opens from Add a project (**Start a new app instead**), from the switcher (⌘K) and from Settings › Projects. See [New projects](concepts.md#new-projects).
- **Every wizard** (Add a project, Create a new project, Set up Strukt): close at the top right, **Back** on the left of the footer (none on the first step, what you entered stays), **Continue** on the right. Continue does what the step's choice says, and its label names it.
- **New space** (⌃⌘N): a new branch or an existing branch or PR, name, project, based on, branch, ticket, where it opens (**Editor** or **AI**, not asked of a Vibe coder), brief, how it starts (**Start**, **Set up and wait**, **Blank**) and **Approvals** (the project's level is picked, **Don't ask** confirms first). When memory is tight it says so, with **Queue it instead**.
- **Add to queue** (⌃⌘⇧N): see [Work](#work).
- **Outbox**: what waits for a connection, each with **Send…** or **Discard**. Each asks first: Send names the item and what it does, like **Open the draft PR**, and Discard asks before it drops one.
- **Welcome back**: after a restart, spaces that were working are paused. Resume them all, or leave them paused.
- Quitting with work running: **Keep working**, **Pause everything** or **Cancel**. Spaces that only wait for you don't count as running, so with only those Strukt quits without asking.
