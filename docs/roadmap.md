# Roadmap

What comes next, per product, in plain words. Nothing here has a date, and the order inside each group is roughly the order it will be built. Each item says what changes for you. Built work leaves this page: the user guide and the build plan describe it.

The build plan (`docs/plan/strukt-build-plan.html`) keeps the detail of what each product does. The launch steps are in [launch.md](launch.md).

## Strukt for Orca

The plugins' first release ships what the [Strukt for Orca guide](user/orca/README.md) describes. After that:

- **Today.** Your day in one tab: the brief, what needs you, free time around meetings, a plan you approve, meeting prep and a standup to copy (build plan, D36).
- **One host seam for every product.** The queue, workflows, governor and dashboards run in the core through one host interface, so the plugins stop carrying their own glue (build plan, Products and hosts).

## Strukt for Mac

- **Today on the Mac.** Home opens on your day, with the calendars on your Mac, meeting alerts with Join, focus blocks, a people inbox with replies in the Outbox, and End the day (build plan, D36).

### Providers

- **Jira as a tracker.** Your Jira issues show in Work next to Linear's, and a space started from one links back to it, comments on it and moves its status.
- **GitLab and Bitbucket as code hosts.** Ship as draft PR, checks, review requests in Code Review and posting your review work the same way they do on GitHub.
- **Bedrock and Vertex in setup.** Choose Amazon Bedrock or Google Vertex AI in setup, with the region and profile, instead of environment variables the engine starts with.
- **Other AI agents.** See [AI agents](#ai-agents) below.
- **Sign in without a client id.** A registered Strukt app for Linear (and the other services that use OAuth), so Sign in with Linear works with one click. Today it needs your own OAuth app's client id, or an API key.
- **Images in GitHub PRs and reviews.** Evidence and screenshots go into the PR or review by themselves. GitHub has no upload API for apps, so today Strukt adds a to-do to attach them by hand.
- **More kinds of references.** Today a space can carry reference repos and sites. Later, other kinds of references the agent reads while it works.

### AI agents

Claude is the only agent Strukt runs today (decision 8). Other agents and text generators come in as Experimental integrations: off until you turn them on, never called Ready until a release check passes against the real service, and never in a space unless they run in Strukt's sandbox and ask before tools. The build plan has the steps, the order and a rough timeline in deliveries D20 to D31.

- **Claude hardening (D20), being built.** A repo's own settings can't send your prompts or sign-in elsewhere. Claude and its MCP servers never outlive the engine. Stop always stops. Startup errors say what to fix. You see Claude's thinking, its subagents and its edits as they happen.
- **Experimental integrations (D21, ADR 0034), built.** A closed Experimental integrations section in Settings › Connections, a switch for each one, and cards that list what isn't checked.
- **More for Claude (D22).** Edit an earlier message and try again, several Claude accounts side by side, and suggested next prompts.
- **Strukt's tools for every agent (D23, ADR 0045), built.** Needs you questions, Home's tools and skills reach other agents too, through an MCP endpoint only their session can use. Nothing changes for you until the first other agent arrives.
- **Text generators (D24).** Titles, handovers and PR descriptions from another model: OpenAI, OpenRouter, Ollama, LM Studio, any OpenAI-compatible endpoint, or the Anthropic API. Costs from a price table, and "Unknown price" when there is none.
- **Codex (D25).** In spaces, Home and reviews, with the same sandbox, guard and cards.
- **Agents that speak the Agent Client Protocol (D26, D27).** Any agent you installed, by its command. Then Grok Build, Kiro and fx, and later Copilot, Devin, Droid, Mistral Vibe, GLM, Kimi, goose, Qwen, gemini-cli and the Claude ACP agent. Installing agents for you waits for its own decision.
- **Antigravity (D28).** With a Gemini key or Vertex first. Its Google sign-in waits for a decision on third-party sign-ins.
- **Gateways (D29).** Claude through a router you name, Codex through an OpenAI-compatible address, as new ways to sign in.
- **OpenCode, Pi and Muse (D30).** Each after a licence check, each with its gaps listed.
- **Cursor (D31), waiting.** Its SDK can't ask before a tool runs yet, so it can't work in a space. Nothing is built until it can.

### Services

Claude, GitHub and Linear are Ready (checked before every release), and only they show on the website.

- **More services Ready.** GitLab, then Jira, Bitbucket and popular MCP servers, then other AI agents (each Experimental first). Each needs its kind's contract suite, a release check and a real run before it is called Ready. Jira through MCP first needs the MCP-mapped tracker to pass the tracker contract against a real site.
- **Linear and other MCP trackers checked on release.** A release check with an MCP sign-in kept in an isolated home.

### Projects

- **Nuxt and Solid as presets** in Create a new project. They work today when you type their name.
- **The code host's own name** in Create a new project's copy, instead of always "GitHub".
- **Create a new project from more places**, not only from Add a project.

### Releases and downloads

- **A first real release run on GitHub**, with the repo settings in [releasing.md](releasing.md) (tag ruleset bypass, environment rules).
- **Downloads open.** The three R2 secrets in GitHub's `downloads` environment, a first upload, then opening downloads on the website and in the Access app.

### Platforms

- **Linux.** Strukt and its engine on Linux, with the same memory-aware engine, sandbox and Keychain-equivalent secret store.
- **Signed builds and updates.** Once the Apple Developer membership exists, builds are signed and notarized, the engine helper is signed too, macOS opens them without the Privacy & Security step, and Strukt updates itself from Settings › Advanced › Updates. Until then, test builds are installed by hand. The steps are in [releasing.md](releasing.md#turn-on-signing-notarization-and-updates).

### Security

- **Updated editor Markdown extensions.** The editor server's built-in Markdown extensions still bundle an older math library. They move when VS Code ships fixed versions and VSCodium builds that release. A test flags it when the pin changes.

### Dashboards and MCP

- **Fresh tokens in long sessions.** An agent session that runs for hours keeps the token it started with. Later it picks up the refreshed one.

### Engine

- **No polling in the window.** The window's remaining polls move to the engine's events, a few at a time.

### Editor

- **A sandbox for the editor's extensions.** Extensions such as linters and formatters load your project's own config files. Later they run under their own sandbox, separate from your terminals, so a config file an agent changed can't reach beyond the project.
