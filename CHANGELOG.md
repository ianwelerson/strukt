# Changelog

What changed in each version of Strukt for Mac, newest first. Every other Strukt product keeps its own changelog next to its code. The app shows a version's notes once after it updates, and **Settings › Advanced › Updates** shows them again with **What's new**. A release adds a heading with its version, like `## 0.5.0`; a build whose version has no heading shows **Unreleased**.

## Unreleased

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
