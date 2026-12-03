# Security and privacy

Strukt runs on your Mac and keeps your work there. It has no accounts and sends no telemetry. This page says where your data and secrets live, what agents can and can't do, and what always asks you first.

## No telemetry, no account

- Strukt sends nothing about you or your work anywhere. The telemetry key exists and is always off, with no setting to turn it on.
- There is no Strukt account and no sync. Moving to another Mac is **Settings › Advanced › Export settings**, a file you carry yourself, without any key or token.
- The network calls Strukt makes are the ones your work needs: your AI provider, your code hosts and trackers, the MCP servers you added, the MCP Registry when you search it, extension downloads from Open VSX, the connection check every 30 seconds, and the icon of an MCP server Strukt has no logo for: the engine asks the server's website (or its package's homepage on npm or PyPI) for its favicon, sending only that request, at most once a week per server, and the same for a service shown in Discover or a recommendation, and never while you're offline or in low-bandwidth mode. Icons are kept in the data folder's `icons/`. While a text generator (an experimental integration for small calls) or Codex is on, the engine also reads a public price list from GitHub once a day, asking only whether it changed, and never while you're offline or in low-bandwidth mode. Only the prices are kept, in the data folder's `cache/prices.json`.

## Where your data lives

- **Strukt's data folder**: `~/Library/Application Support/strukt`. The database (spaces, transcripts, settings, usage, dashboard values), logs, editor settings, review checkouts and spaces' worktrees.
- **Your repos**: only what you commit. A project's shared config in `.strukt/` holds no secrets and no usage. See [The `.strukt/` folder](strukt-folder.md).
- **A space's notes** stay in its `.strukt/local/`, which git ignores.

## Secrets

- Keys and tokens live in your macOS **Keychain**: the Anthropic key, GitHub and Linear tokens, text generator keys, Codex's OpenAI key, MCP server secrets and OAuth tokens. They are never written to a file. Codex gets its key over its own protocol when a chat starts, told to keep it in memory only, never in its arguments, its environment or its folder. The `strukt` command never takes a key as an option, where it would land in your shell history: `--ask-key` asks for it without showing it.
- The engine saves a key in the Keychain through macOS's own `security` tool, passing it over a pipe, never as a command argument other processes could see. A key or token is one line of plain characters, up to 16,384 long. Long ones, like an MCP server's sign-in, are kept in a few Keychain items that belong together.
- What the Keychain doesn't stop: items saved by the `security` tool can be read by that tool without asking. So a program running as you can read them with it. Agents can't: their sandbox and rules deny reading the Keychain.
- When the Keychain is locked or macOS denies access, Strukt says so where the key is used. It never treats that as a missing key.
- An agent's MCP servers get their secrets (headers, environment values) through a pipe the agent program reads once as it starts. They are never on its command line, where other programs could read them, and never in a file. A server that runs as a command gets its own secrets in its environment, as it needs them.
- Each data folder has its own secrets. The usual folder keeps them in the Keychain under the service `Strukt`. Any other folder (`STRUKT_HOME`, a dev preview) uses a service of its own, so it never reads or replaces your keys. `STRUKT_SECRETS=memory` keeps them in memory only. `strukt status` says which store the engine uses.
- Secrets are redacted from logs and transcripts. Links show without their query strings, which can hold preview tokens.
- An MCP server or a dashboard in the repo only **names** a secret. Each person enters their own value, on their own Mac. Strukt refuses a value in those files that looks like a secret.
- Export settings leaves every key and token out.

## What agents can do

Agents work inside their space. Three layers hold that line:

1. **A macOS sandbox** around every agent process. It may write only to its space, temp folders and its reference copies. Strukt's own data folder, the Keychain files, SSH keys and cloud credentials are denied. Code host credentials and tokens are kept out of the agent's environment. ssh may read `~/.ssh/known_hosts`, `~/.ssh/config` and the files it includes, and public keys (`*.pub`), and use your SSH agent, so `git fetch` over ssh and ssh commit signing work. Your private keys stay unreadable.
2. **An allowlist of commands.** A shell command runs without asking only when every command in it is a known program with known-safe arguments. Anything else becomes an approval card in Needs you. A card can offer **Always allow** for that command (`pnpm install`, by its first words) or tool in this project. It then runs without asking in every space of the project. The list is in the project's settings, AI tab, under **Runs without asking**, with **Remove**. It stays on this Mac, never in the repo. Shells, launchers like `env` and `xargs`, network clients and code passed to an interpreter never get one, and a refusal rule still wins. Commands built at runtime (from base64, hex, reversed text, eval) are refused. Each space's [approval level](concepts.md#approvals) widens what runs: **Ask for risky** (the default) adds everyday dev work, **Don't ask** every command in the space except programs that act outside the sandbox (`sudo`, `open`, `ssh`, `kill`, Docker containers). A level never lifts the sandbox or the rules below, and only you change it.
3. **Rules the engine enforces**, where the agent can't change them. Agents can never:
   - merge a PR or mark one ready, by any command, API or web form,
   - push to a protected branch (an environment's base, main, master, develop, staging, release branches, production), force-push a shared branch, or rename the branch,
   - run `git push`. Pushes go through Strukt, with a hardened git config, after local checks pass on that exact commit. The agent asks with its `push_branch` tool, which runs Strukt's checks when needed and asks you first. Checks it runs in its own shell don't count,
   - open a PR by itself. Once the branch is pushed, the agent asks with its `open_draft_pr` tool. You get the **Open a draft PR?** card in Needs you, and Strukt opens it as a draft from your code host account after your yes. Offline, it waits in the Outbox. To change the title or description first, use **Open a draft PR** in the space. Marking it ready, approving and merging stay yours,
   - write outside the space,
   - change their own settings and hooks, Strukt's state or rules, or `.strukt/rules.md`. Copies of those files inside packages (`node_modules`, `.venv`) are the packages' own and install as usual,
   - change the editor's settings and tasks (`.vscode/`, `*.code-workspace`), which the editor runs outside the sandbox,
   - read the Keychain, SSH keys or cloud credentials,
   - publish or delete in a CMS,
   - send requests a project marks as creating real data,
   - take your actions: answer cards, switch travel mode, send the Outbox, change settings.

The local checks Strukt runs before a push run the space's code, so they get the same sandbox and the same clean environment as the agent.

### An agent's shell is like your terminal

An agent's shell in a space starts with your terminal's setup, so the commands you run work for it too:

- **Your login shell's variables.** Strukt reads them when the engine starts: PATH, locale, nvm, asdf, mise and the rest of your profile. Anything that looks like a credential is left out (names with TOKEN, SECRET, PASSWORD, KEY, AUTH and the like, URLs with a password, known token shapes), and so are one window's variables.
- **git.** Status, commit, rebase, stash, tags, fetch and pull over ssh with your SSH agent or over https for public repos. New branches work. Branches that were there when the session started (the base, other spaces', yours) can't be moved or deleted. The repo's git config, hooks and other worktrees stay as they are. `git push` goes through `push_branch`.
- **GitHub.** gh has no sign-in in a space, because its token would be readable. Agents use Strukt's `github` tool instead, which runs read-only gh commands as you (pr view, list, diff, checks, issue view, run view, api with GET). Draft PRs go through `open_draft_pr`. Anything else that changes GitHub stays with you.
- **Git hooks.** The project's hooks run for the agent's commits, as for yours. A space whose hooks folder is missing (husky's `.husky/_`) says so in its details, and the agent is told after a commit. It never commits with `--no-verify` unless you allow it.
- **The Run and the editor.** The `run_app` tool reads the space's Run (its state, port and output) and stops it. Starting it asks you, since it runs as you outside the sandbox. The `editor_context` tool tells the agent which files you have open, what you selected and the problems the editor shows, for files in the space only. Strukt keeps that in memory, never on disk.
- **Packages.** npm, pnpm, yarn, bun, pip, uv, go and cargo install into the space with Strukt's own caches. Registry tokens in `~/.npmrc` never reach agents: a package that needs one is installed by you in the space terminal, or by the project's setup command.

When a command fails on something an agent never gets (a key, a token, a write outside the space), Claude is told what to do instead with the command's output: ask you to run `ssh-add`, call the `github` tool or `open_draft_pr`, ask you to run the install.

A repo's own Claude settings (`.claude/settings.json`) still apply, except where Claude's requests go and how it signs in. The API host, proxies, TLS trust, telemetry endpoints and credential helpers a repo sets are ignored, and a repo that sets the key or token a session signs in with doesn't start until you remove it. Agent processes and the MCP servers they start stop with the engine, even when it crashes.

Code an agent writes runs outside the sandbox when you run it: in a terminal, with Run, or when an editor extension loads the project's own config (an ESLint or Prettier config, for example). Look at what the agent changed before you run it.

Agents get only the MCP servers you added in Strukt. A repo's own `.mcp.json` never starts a server you didn't confirm.

Code Review sessions and Ask tabs are read-only. The review chat runs tests in a PR's checkout only when you allow it on that PR.

## What always asks you first

Anything irreversible or external confirms first, in every client: the app, the command line, the terminal dashboard and Home.

- Approvals don't change this list: even at **Don't ask** these still ask, and so do MCP tools and starting a space's Run.
- Opening a draft PR, posting a review, pushing, sending a wrap-up note, moving a ticket (except to “started” when its space starts, a setting).
- Marking a PR ready, approving and merging are always yours. Strukt never merges.
- Running a new MCP server, and running one again after a pull changed its entry.
- Each dashboard's refresh calls, once per Mac.
- Committing `.strukt/` changes. Strukt never pushes from there.
- Sending each Outbox item when you are back online.
- Installing a skill or the checks browser.
- Home's actions: anything Home does that changes something is a card you confirm. Some actions Home never has at all. The [command line reference](reference/cli.md) lists, for each action, whether Home may run it, must ask you, or never can.

Checks use obvious test values on local, preview and staging sites. Production asks first.

## The app itself

- The window's renderer is sandboxed, with context isolation and a strict content security policy. It reaches the engine only through a small typed bridge.
- The engine listens on a Unix socket only you can open, and every call needs a token that changes on each start.
- The editor server listens on 127.0.0.1 only, with its own connection token.
- The engine and the `strukt` command run as their own program inside the app, Strukt Engine. The app itself refuses to run scripts, so no other program can borrow its name or its permissions (like Screen Recording).
- Extensions come only from Open VSX.
- The checks browser is Strukt's own, with an empty profile. It never opens your browser or its sign-ins.

## Dev preview mode

A development build of Strukt can run with a copy of your data, named Strukt Preview with its own badge. Two locks keep it harmless: its engine starts no work, and every AI provider refuses to start an agent. A packaged app never runs as a preview. See [Troubleshooting](troubleshooting.md#dev-preview-mode).
