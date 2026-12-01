# Changelog

What changed in each version of Strukt for Mac, newest first. Every other Strukt product keeps its own changelog next to its code. The app shows a version's notes once after it updates, and **Settings › Advanced › Updates** shows them again with **What's new**. A release adds a heading with its version, like `## 0.5.0`; a build whose version has no heading shows **Unreleased**.

## 0.2.0-alpha.1

Needs a Mac with Apple silicon and macOS 13.5 or later.

- **Today.** Turn it on in Settings › Features. Home opens on your day: meetings with what each is about, free time to focus, what needs you first and what happened overnight. Strukt plans your free time and offers to start queued agents before long meetings, and nothing starts until you approve it. Each start still waits for memory and a work slot, and says why when it waits.
- **Home's Overview with Today.** A large welcome at the top, then the next meeting, today's calendar with free time and the agent starts to approve, and First up. Everything else follows below. Setup cards say what Today still needs, each with Hide.
- **Your name.** Setup asks what Strukt should call you, and you can skip it. With a name, Today opens with Good morning and your name, and Home asks what to work on by name. Change it in Settings › General.
- **Calendars.** A calendar address in iCal format, kept in your Keychain, or the calendars on this Mac after macOS asks once. Events stay on this Mac.
- **Meetings.** An alert a few minutes before each meeting, with **Join** and **Prep**. Prep shows the tickets, pull requests and spaces it links to. Paste your notes and action items become ticket drafts that **Create** files after you confirm. The menu bar shows what is next.
- **Standup and End the day.** A standup to copy, written from what moved. End the day pauses or archives spaces, shows what waits in the Outbox and picks tomorrow's first item.
- **Focus.** Holds notifications and delivers them as one at the end. Approvals an agent waits on still come through. It can run a Shortcut to turn a macOS Focus on and off.
- **People.** Mentions and messages from GitHub and from messaging MCP servers you map, kept 7 days. A reply waits in the Outbox until you press Send.
- **Settings.** Saving a project's settings keeps the keys in `.strukt/project.json` that this version doesn't know.
- **Spaces.** A space whose branch waits for your check of sealed files says **Check the branch** everywhere, not Setup failed.
- **Sandbox.** Sessions on your main Claude account get a Claude folder of their own per space, with your instructions and skills copied in, so `~/.claude` and `~/.claude.json` stay out of an agent's reach (ADR 0075).
- **Engine.** Free memory is what macOS counts as available, including compressed memory and file cache it can reclaim (ADR 0074).

- **Dashboards.** Charts space their dates so they don't overlap, and a timeline shows each date once. Build with AI names suggested charts in the tool's own words.

## 0.1.0-alpha

Needs a Mac with Apple silicon and macOS 13.5 or later.

The first alpha of Strukt, a macOS app for daily coding work with AI agents.

- **Spaces.** Each piece of work gets its own git worktree and branch, with its own ports, env, notes, terminals, editor state and AI session. No ticket needed.
- **Projects.** A repo, or a single app inside a monorepo.
- **The engine.** A background engine starts queued work only when memory allows, pauses heavy processes under pressure and keeps the Mac responsive.
- **Home.** A long-running chat that knows every project and space, and starts or steers work after asking.
- **Work.** Your queue of briefs and of items assigned to you when you connect a tracker.
- **Code Review.** PRs waiting for you, reviewed with AI.
- **A real editor.** A full code editor in every space, backed by a local server.
- **Providers.** Trackers, code hosts and AI agents plug in as providers. GitHub, Linear and Claude come first.
- **The `strukt` command and terminal dashboard.** Everything the app does, from the terminal.

Home, Work, Code Review and other features can each be turned off in setup or Settings.
