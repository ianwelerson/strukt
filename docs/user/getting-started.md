# Getting started

This page takes you from a download to your first space: install the app, open it past macOS's check, and walk through setup.

You need a Mac with Apple silicon and macOS 13.5 or later, git and an Anthropic API key. Strukt runs on your Mac, with no account to make.

## Install a test build

Test builds of Strukt carry their own signature instead of an Apple one, so macOS asks you to allow the app once. After that they work like any app.

1. Open the `.dmg` and drag **Strukt** into **Applications**. (A `.zip` build unzips to the same `Strukt.app`.)
2. Open Strukt from Applications. macOS says it can't check the app for malicious software, and offers only **Done** or **Move to Trash**. Click **Done**.
3. Open **System Settings › Privacy & Security** and scroll down to **Security**. You see a line saying Strukt was blocked. Click **Open Anyway**, enter your password, then click **Open**.

On older macOS versions you can also right-click (or Control-click) Strukt in Applications, choose **Open**, then click **Open** in the dialog.

You do this once. Test builds then update themselves: Strukt downloads a newer test build in the background, checks it against the checksum on Strukt's download site, and **Settings › Advanced › Updates** offers **Restart to update**. This works only when Strukt is in a folder it can write, like Applications. Run from the disk image, or from a copy macOS moved to a temporary folder, it offers **Download the update** instead: quit Strukt, replace the app in Applications and allow it again the same way. When the new build opens, it restarts the engine as its own version: at once when nothing runs, or after asking when work is in progress. Each release lists its files' checksums in `SHA256SUMS.txt`.

Signed builds open without these steps and update themselves the same way, with Apple's signature check as well.

The engine ships inside the app. The first time Strukt opens it starts the engine, a background process that keeps running when you close the window or quit, so queued work carries on. The status bar says **Engine** once it's connected. See [The engine](troubleshooting.md#the-engine-daemon).

Your data lives in `~/Library/Application Support/strukt`, outside the app, so replacing the app keeps your projects, spaces and settings. Keys and tokens live in your Keychain.

## First-run setup

The first time Strukt opens, **Set up Strukt** walks through the steps below. Each step's title and description stay at the top while the step scrolls. Setup takes about five minutes. Every step can be changed later in Settings, and **Settings › Setup and health** runs setup again. **Finish later**, the close button at the top right, closes it. **Back** keeps what you entered. Connections is left out when neither Work nor Code Review is on, and Editor and Command line when you build as a Vibe coder. It opens again on the next start until you have a project.

### Welcome

What Strukt is, in a sentence, and what Strukt should call you. The name is optional: leave it empty and Strukt greets you without it. Change it later in **Settings › General › Your name**. Click **Get started**.

### How you build

**How do you build?** Pick **Developer** or **Vibe coder**. Developer keeps everything: the editor, files, code review and the terminal beside the AI. Vibe coder is for people who don't write code themselves: you describe what you want and the AI builds it, explaining as it goes. Picking it here turns off Code Review, Work and Activity (turn them back on in **Settings › Features**), skips the Editor and Command line steps, and asks **How complex should the code be?**: **Simple** (plain code you can follow and learn from, with comments that teach), **Standard** or **Advanced**. Change both later in **Settings › General › How you build**.

In Vibe coder:

- A space shows **Overview** and **AI** only. The Editor view and **Terminal** are hidden. Switch to Developer and they're back, with nothing lost.
- Words like project, branch and pull request have an info mark that explains them.
- After a turn that changed files, **Explain what changed** under the AI's reply asks it to say what it did, in simple words.
- The space's **Overview** has **Check security**, which asks the AI to check the space's changes for security problems, with a security review skill when one is installed.
- The AI talks in plain words, explains terms the first time, sums up each change and suggests a security check before you share the work.

The code complexity level applies in both modes.

### Code folder

**Where is your code?** Strukt suggests a folder it found, like `~/Workspace` or `~/Code`, marked **Suggested**: click **Use this folder**, or **Choose another…**. Nothing is read until you pick one. Strukt then finds the git repos in it and lists them. A folder you chose before shows its repos right away. This is your **Default folder for new projects**: new clones and new projects go here unless you choose another folder. Keep repos in more places? **Also look for projects in** lists more folders: **Add folder…** picks one, **Remove** stops looking in it. Nothing in these folders changes: spaces live in Strukt's own folder, so tidying them never deletes work.

### Requirements

What this Mac has, each marked ready, needs a look, or missing, with how to fix it:

- **git**, new enough for worktrees. Required.
- **Xcode Command Line Tools**. If they are missing, run `xcode-select --install` in a terminal.
- **Node**, which runs Strukt's engine.
- **GitHub CLI**. Optional: when you are signed in, Strukt can reuse that login. Otherwise you can paste a token. When it is installed but not signed in, **Sign in…** opens Terminal on `gh auth login`. When it isn't installed, **Install…** opens Terminal and installs it with Homebrew. Finish in Terminal and come back: the checks run again when Strukt's window is active again.
- **npx**, **uvx** and **Docker**. Optional: MCP servers often run with them. npx comes with Node.js, uvx with uv (`brew install uv`). `strukt doctor` and an MCP server that can't start name the same program and what to install.
- **Disk**: free space. Each space is a copy of its repo.
- **Screen Recording**, optional, for the checks that take full-resolution screenshots. **Open System Settings** first asks macOS once, which adds Strukt to the list, then opens the pane. Turn Strukt on, then quit and reopen Strukt.

**Check again** (top right) runs every check again.

Strukt finds your tools the way your terminal does: the engine uses your login shell's PATH, so `gh`, `npx` and others installed with Homebrew or a Node version manager are found even when Strukt is opened from the Dock.

### AI provider

Claude is the default AI provider. Choose how Strukt signs in:

- **Anthropic API key**: create one at console.anthropic.com and paste it. **Continue** checks it with Anthropic and saves it in your Keychain, never in a file. Only Anthropic saying the key is wrong stops it. Offline or when Anthropic is busy, the key is saved and the first chat checks it. You pay per token. Chats offer only the models Anthropic says the key can use.
- **My Claude CLI login**: use Claude without an API key. Strukt runs your own `claude` command, so work uses your Claude account, your plan and its limits. Nothing about it is free or unlimited, and a usage limit pauses work with a card until it resets. The step shows whether the CLI is signed in and on which plan, and **Sign in…** opens Terminal on `claude auth login`. When `claude auth status` can't say, Strukt asks Claude Code itself, without a chat and without spending tokens. **Continue** uses that login. Strukt never reads the CLI's login.

  Spaces run `claude` in a sandbox that can't reach that login, so they get a token of their own. The **Spaces** row shows whether they have one. **Connect Claude…** (or **Continue**, when they don't) runs `claude setup-token`: your browser opens and you approve. The page then shows a code: paste it in the row, and the token goes to your Keychain. If that doesn't finish, choose **Finish in Terminal**: Terminal runs `claude setup-token`, you approve in your browser, and you paste the token it prints in the row. It needs a Claude subscription. A chat that couldn't sign in offers the same button.

  With that token, chats and small calls run Strukt's own copy of Claude Code, so an update to your `claude` can't break them. Without it, Strukt runs your `claude` and first checks its version. If it's older than the one Strukt was built with, the chat says so: run `claude update` in Terminal, or connect Claude.

Running setup again shows the choice you saved, marked **In use**. Settings › AI › How Strukt signs in to Claude changes it too. Settings › Connections shows Claude as connected only when the chosen way works. Its card shows the same status as the website for the way you chose, how it signs in and your plan (**Connected with Claude Max**). Your Claude CLI login reads **Ready**. A way reads **Works, not tested** until it has passed against the real service (see [Services Strukt works with](services.md)).

Without Claude, an experimental agent you turned on can be the default. Setup and Settings › Connections suggest the one that fits best and ask first (see [Experimental](services.md#experimental)).

### Features

**What do you want to use?** Turn features on or off: Home, Work and queue, Code Review, Activity, Skills, Time sheet and Travel mode. A feature that is off is gone from the sidebar, the switcher and the status bar, and runs nothing in the background. See [Optional features](concepts.md#optional-features).

### Connections

The built-in providers your features use: GitHub as a code host (for Work and Code Review) and Linear as a tracker (for Work). Both are optional. Connect only what you use, and add more later in **Settings › Connections**.

Each is one line: the provider and its kind, how it is signed in, and **Connect** when it isn't. In Settings › Connections each connected built-in card also shows its status from [Services Strukt works with](services.md), the same words as the website. A card that isn't connected says **Not connected** in its pill and its Status. When the GitHub CLI is installed but not signed in, the GitHub card says **Not signed in** and offers **Sign in to the GitHub CLI…**.

- **GitHub**: **Connect** reuses your GitHub CLI login. If the CLI isn't signed in, a note under the row says so, with **Sign in to the GitHub CLI…** (opens Terminal) and **Paste a token**.
- **Linear**: **Connect** signs in with Linear when you have your own Linear OAuth app's client id. Otherwise it opens two ways in: paste an API key and **Save and connect**, or **Sign in…** with Linear's MCP, which needs no key and signs you in in the browser. While Strukt waits for you in the browser, **Copy link** gives you the sign-in page. Open it yourself when your browser didn't open. The row then says whether it worked. **Map to a kind** on its card in Settings › Connections brings its items to Work.

### MCP servers

**MCP servers on this Mac**: the servers your other apps on this Mac already have configured, grouped by the app they came from. Each shows the exact command or address it runs. Check the ones you want and pick each one's **type** (tracker, code host, docs…), which tells Strukt what to use it for. **Add N and continue** adds the checked ones. Servers already added are marked **Added**. Added servers work in every project, and a project can turn one off. Secrets in those configs are read again when they're added and saved in your Keychain. See [MCP servers](mcp.md).

### Editor

Strukt uses VS Code's editor. Bring your setup over: settings, keybindings, snippets and extensions (from Open VSX). Check what to bring over. **Import and continue** brings it over and installs the checked extensions one at a time, showing which one it is on. Large extensions take a while. The step is locked until it finishes. With nothing checked, **Continue** changes nothing. Running setup again leaves what was brought over before unchecked. Settings that look like secrets are left out. When VS Code uses another theme than Strukt's default, the step offers it first: **Use it** (or **Install and use…** from Open VSX) sets it for the app and every editor. **Keep Strukt's** keeps One Dark Pro Night Flat. Change it any time in Settings › Appearance.

### Command line

Everything in Strukt also works from a terminal with the `strukt` command. **Link…** asks first, then adds a link at `~/.local/bin/strukt` to the command inside the app. Nothing else on your Mac changes. If `~/.local/bin` isn't on your PATH yet, add `export PATH="$HOME/.local/bin:$PATH"` to your shell profile. **Settings › Advanced** links or unlinks it later. Move Strukt to Applications first: a link to a copy macOS runs from a temporary folder would break.

### First project

**Add your first project**: pick one of the repos setup found and click **Set up…**. Add a project opens over setup and reads the repo: its apps (in a monorepo you pick which become projects), commands, environments. **Back to setup** (top right) brings you back here, and adding the project goes on to Done. See [Projects](concepts.md#projects).

### Done

**You're set**: a summary of what setup did. **Open Home** (or **Finish** when Home is off) closes setup.

## Setup from the terminal

`strukt setup` asks the same questions in a terminal: requirements, code folder, AI key, features, connections, MCP servers on this Mac, the editor import and a first project. Secret answers aren't echoed.

```sh
strukt setup          # the whole walk-through
strukt doctor         # only the requirement checks (strukt setup check still works)
strukt setup state    # whether setup finished, and your project folders
strukt setup folders  # the folders Strukt looks for projects in
strukt setup add-folder --folder ~/Clients   # look in one more folder
```

The command comes with the app: link it in setup's Command line step or **Settings › Advanced** (see above). It runs with the app's own Node, so nothing else needs installing. From a source checkout of Strukt, run it as `pnpm strukt setup`. See the [command line reference](reference/cli.md).

## Your first space

A space is one piece of work: its own branch and folder, ports, notes, terminals, editor state and AI session.

1. Press **⌃⌘N** (New space), or click **+** on a project in the sidebar.
2. Choose **Start from**: **A new branch**, or **An existing branch or PR**. For an existing one, pick a branch from the list (newest first) or paste a PR's number or link and click **Find PR**. The space opens on that branch as it is, and its PR goes into the environment's base branch. Name it (an existing branch names it when you don't), pick the project and, for a new branch, what it's based on, and choose how it starts: **Start** (the AI starts on your brief), **Set up and wait** (the AI explains the plan and stops) or **Blank** (just the space, no prompt).
3. Write the brief: what to build, in your words. A ticket is optional.

The space opens at once. Spaces you start yourself never wait in the queue. To line work up instead, use **Add to queue** in Work (⌃⌘⇧N). See [Work and the queue](concepts.md#work-and-the-queue).

## Next

- [Concepts](concepts.md): how projects, spaces, chapters, Home, Work and the engine fit together.
- [Screens](screens.md): every screen in the app.
- [Troubleshooting](troubleshooting.md): logs, the daemon and dev preview mode.
