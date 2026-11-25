# MCP servers

MCP servers give agents tools: a tracker, an error monitor, docs, a design tool, a CMS. Strukt runs the servers you add, shows each one's exact command before it runs, keeps their secrets in your Keychain, and hands their tools to the agents that should have them.

## App-wide or per project

- **App-wide** servers are added in **Settings › Connections**. Every space, every project chat and every dashboard can use them. They show on each project's Connections tab under **From the app**.
- **Project** servers are added on a project page's **Connections** tab. They are written to the repo's `.strukt/mcp.json`, so they can be committed and shared, and they reach that project's spaces and chat. A server added to the whole repo's project reaches every app of the repo. One entry can also list only some apps.

A project can turn off any server that reaches it, for itself only.

**Export settings** carries the app-wide servers, without their secrets. A project's servers travel in its repo's `.strukt/mcp.json` instead, so the other Mac confirms them there.

Each work session in a space gets the servers that reach its project, are on there and work. Agents get only servers you added in Strukt: a repo's own `.mcp.json` never starts a server you didn't confirm.

Home's own chat gets only the app-wide servers. A project's servers stay in that project: its spaces, its chat and its dashboards. An app dashboard in Home still reads a project's server, through that project.

In Home and a project's chat, a tool the server marks read-only runs at once. A tool that changes things, or isn't marked, shows a **Use … from …?** card in the chat first, and runs only once you confirm it. A tool from a server outside the chat's reach is refused.

A server that needs a sign-in, a key or a fix (**Needs a sign-in**, **Not answering** and the like) is left out of new sessions until a check or a call works again. A server that is turned off, or turned off for the project, is left out too, and nothing calls it.

For an HTTP API that has no MCP server, add an [API source](dashboards.md#api-sources) instead. Strukt calls it itself, for dashboards and for agents. Agents call it through a tool Strukt runs, so its key never reaches them.

## Adding a server

The **MCP** tab in the sidebar has it all in one place: **Discover**, **Recommended** for each project and **Installed** by scope. **Connect** and **Add MCP server** ask first whether it is for one project or **Globally**. Settings › Connections and a project's Connections tab use the same add flow and cards.

In **Settings › Connections**:

- **Discover** searches the MCP Registry (**Search MCP servers**), official servers first. Each result shows the service's logo, or its website's icon when Strukt has no logo for it, or its initials.
- **Recommended for your repos** lists servers from what your repos use: dependencies, config files, variable names in `.env.example`. **Connect…** uses the service's official server.
- **Add an MCP server** finds a server in the MCP Registry or takes what the service's docs give you. See below.

A project's Connections tab and the MCP tab's **Recommended** show recommendations per project, read from its files, each with why and the file: “Recommended because web uses Sentry”. A service that is connected or already in the repo's `.strukt/mcp.json` isn't recommended, and neither is one you just removed. **More › Not for web** stops recommending it in that project only, with **Undo** right after. **2 dismissed** lists the ones you set aside, each with **Recommend again**. **Dismiss** in Settings hides one for the whole repo. **Recommend again** in a project brings it back there too.

Adding a server by hand is the same everywhere:

- **Find it in the MCP Registry**: search the registry as Discover does, official servers first, each with its **Official** badge or who it runs through. Pick one and the form below fills in. Every field stays editable.
- **Or set it up yourself**: **Fill in** the fields, or **Paste from the docs**: the `mcpServers` JSON block, the add command (like `claude mcp add --transport http resend https://mcp.resend.com/mcp`), a command line or an address. Strukt fills the form, and you can change any field after. Every value that looks like a key is marked **Secret**, so it goes to your Keychain, never to a file. A placeholder like `<your-key>` is left for you to paste at the next step.
- **Name**.
- **How it connects**: **Address (HTTP)**, the default, when the docs give a URL like `https://…/mcp`, or **Command on this Mac** when they say `npx`, `uvx` or `docker`. Use **Address (SSE)** only when the docs say so.
- **Command** or **Address**.
- **Sign-in**, for an address: **In the browser** when the docs say to sign in, **With an API key** when they give a key (sent as `Authorization: Bearer <key>`, pasted at the next step into your Keychain), or **None**. For a browser sign-in Strukt registers itself with the server first. A server that doesn't allow that but accepts a client document (Railway, for one) gets Strukt's, published at strukt.app.
- **Add custom headers** (for an address) or **Add custom variables** (for a command) shows a table: a key and a value per row, a **Secret** switch that keeps the value in your Keychain, and a button to remove the row. Type in the empty last row to add one. A value with no key, or a key used twice, is flagged on its row, and the form waits until it's fixed.
- From a project, **Where**: **This project only**, saved in the repo's `.strukt/mcp.json` so others who open the repo can add it too, or **Globally**, kept in Strukt on this Mac for every project. The info mark beside **Where** says the same.

When the repo's `.strukt/mcp.json` already has the name, the review says so and offers **Add as <name>-2** (both stay) or **Replace the repo's <name>** (its entry becomes this server, a change you commit).

### Official servers first

Strukt recommends a service's own MCP server, and says who publishes every other one:

- **Official** marks a server the service publishes itself, right after its name: in Discover, recommendations, the server card, a project's Connections and the title of its connect dialog. It comes first.
- A server that works with a known service but isn't the service's own says who it runs through, like “Runs through someone on GitHub, not Neon”. Any other server just says who publishes it, like “Published by usefulapi.io”. Gateways that wrap many services come last. Strukt never picks one for you: a recommendation with no official server opens Discover so you choose.
- Cards show no note about testing. A server Strukt tested end to end says so in **What it gives you** (**Tested: With Strukt, against the real service**).

Strukt knows a server is official from its own checked list of common services (Resend, Better Stack, Sentry, Notion, Linear, GitHub, GitLab, Atlassian, Slack, Stripe, Supabase, Neon, PostHog, Figma, Sanity, Contentful, Postmark), or from the MCP Registry, whose names are verified: `com.resend/…` can only come from resend.com.

A server counts as working with a known service only when something it can't fake says so: its registry name verified on the service's domain or GitHub organization, an address on the service's domain, a repository in the service's GitHub organization, or the service's own package (one in its npm scope, like `@neondatabase/…`). A word in its name never does. A Neon CRM server or a bank account server called Neon is not Neon's, so it just says who publishes it.

Connecting a server from the registry says who publishes it, with a link to its repository: “Published by Neon itself”, “Runs through someone on GitHub, not Neon. Check its repository before you connect.” or “Published by usefulapi.io.” A server whose entry lists no repository says so. `strukt mcp preview` prints the same line.

The connect dialog shows only what the server needs. A key the server takes in `Authorization` is its sign-in: **In the browser** or **With an API key**, the key field showing only for the key. When the key is the only way in, the field shows on its own. Headers and variables the server can take but doesn't need wait under **Optional headers** or **Optional variables**, each with what the registry says it does.

When neither knows a service, Discover offers **Look it up on its website…**, a recommendation in Settings offers **Look it up…**, and a project's recommendation has **Look up its official server** in its **More** menu. Strukt reads a few pages of the service's own site and asks a small AI model where its MCP server is. That uses a small AI call from your account, so it asks first: “Look up Resend's official MCP server on resend.com? This uses a small AI call.” What it finds shows only when it checks out: the address is on the service's own domain and written on its pages, or the package's code belongs to the service. Strukt keeps what it found, so it never asks twice for the same service.

The chats never tell you how to add a server. They show a card with the server and the exact command it runs. **Add server…** opens the same **Add an MCP server** flow, where you review it and paste any key. Nothing runs until you click **Run it and connect** there. When a server needs a key, the chat shows a card with the same key field, saved to your Keychain, never a request to paste the key in a message. Any server can take a key, even one that names none yet: the card asks for the variable it reads. A key you type never reaches the chat, its cards or the logs.

A tracker server that isn't mapped yet gets a **Map a tracker** card in the chats. **Map as a tracker** maps it, so its issues show in Work.

Before anything runs, Strukt shows exactly what it will run or connect to: **Strukt runs this only after you say yes.** Then **Run it and add** (or **Run it and connect**).

During setup, **MCP servers on this Mac** brings in servers your other apps on this Mac already have configured. See [Getting started](getting-started.md#mcp-servers).

## What a server gives you

Each server's card has **What it gives you**, which opens it in a dialog, so the card never grows. Strukt reads it from the server's own tools and resources, as last listed. It calls nothing and uses no AI. Right after you connect a server from **Add an MCP server**, its card says so, and the dialog offers **Make a dashboard** when the server has data for one. The dialog also shows how Strukt uses the server: its kind and each action's tool, or **Not mapped yet** with what Strukt found.

- **Category**: from what its tools and resources do, like **Tracker, from its tools**. Only when the tools say nothing clear does the server's name decide. A server named like a tracker whose tools send email is **Email**.
- What it lets you do, in its kind's words, like **List issues**, **Search issues**, **Read an issue's details**, **Create issues**, **Update an issue's status**, **See projects** and **See teams**. Only what its tools really do. A change says **asks first**.
- **Only reads**: tools the server marks read-only.
- **Changes, asks first**: tools the server marks as changing things, and unmarked tools whose name doesn't read.
- **Not marked, asks first**: tools whose name reads (get, list, search) that the server didn't mark. Strukt never treats an unmarked tool as safe.
- **Data**: where its data lives (workspaces, teams, projects, channels, tables), and its resources.
- **For dashboards**: the tools and resources a dashboard can read on its own.
- **Permissions**: the scopes a browser sign-in granted, or what its key can reach.
- **Setup**: **Nothing more to set up**, or the fix its state asks for. A server that isn't ready still shows what it gave at its last check.

Next: **Map to a kind**, **Use in a chat** (the project chat, or Home's for an app-wide server) and the card's **Make a dashboard**. Right after you connect a server that has data for a dashboard, the section says so with **Make a dashboard**, which opens the builder at **Pick** with that server.

Agents are told the same: for each server in a session, which tools only read and which change things and ask first. The tools they get are exactly the ones the server lists. When a server says its tools changed, Strukt lists them again, so the card, dashboards and the next session follow it.

From the command line: `strukt mcp profile --id <server>`.

## Secrets

A server's secret (an API key, a token) belongs to that server. It is not a project variable. Strukt asks for each one once, in the server's setup, with one line on why: “The Resend server needs your Resend API key to reach your account. It stays in your Keychain.” When the MCP Registry describes the secret, that shows too. A server missing one says which, with a field to paste it.

### A key from the project's env files

When a project's env files already have the key, the field offers **Use RESEND_API_KEY from apps/web/.env.local**. Strukt looks in every env file of the repo (`.env`, `.env.local` and the like, in the root and in each app folder of a monorepo), not in examples like `.env.example`. Choosing it asks first. Then Strukt reads that one value once and copies it to your Keychain for that server. It never reads the file again, so changing the file later changes nothing until you do this again. When no env file has the key, the field says which variable is missing and where Strukt looked, and you paste it instead.

### A key that doesn't work

A server that turns its key down (an HTTP 401 or 403, or a tool that answers "unauthorized" or "invalid API key") shows **Key doesn't work**, on its row and in the chat. **Update key** replaces the value in your Keychain and checks the server again. A server that runs with no key at all and comes back unauthorized shows **No key set**, with a field for the variable it likely reads. Change the name if its docs say another. A number in a tool's answer, like `Issue #401 not found`, never counts.

Secrets go to your Keychain, never into a file, a log or a transcript. A server reads them only when it starts. When a repo's entry leaves out a secret the MCP Registry says the server needs, the review says so and adds it to the entry, by name only. In `.strukt/mcp.json` a secret is only named:

```json
{
  "version": 1,
  "servers": {
    "errors": {
      "command": "npx",
      "args": ["-y", "some-mcp-server"],
      "env": { "SERVICE_API_KEY": { "secret": true } }
    },
    "docs": {
      "url": "https://mcp.example.com/mcp",
      "auth": "oauth",
      "projects": ["web"]
    }
  }
}
```

Strukt refuses a value in `mcp.json` that looks like a secret, and an argument that looks like one: name it with `{ "secret": true }` instead. Each person enters their own value once.

A server entry gives either a `command` (with `args` and `env`) or a `url` (with `headers`, and `transport` `sse` for older servers). `projects` lists the apps that get it. Without it, every project of the repo does.

An `Authorization` header is sent as `Bearer` and the token. Paste the token alone or with `Bearer`: Strukt never sends it twice.

## Editing and removing

On a project's Connections tab each server is one row: its name, where it comes from and where it runs, its state and its tool count, then **Edit**, **Remove** and its menu. Click the row to see the rest in a dialog: its command or address, sign-in, tools, **What it gives you**, **Explore this server** and **Make a dashboard**. A server that needs something shows its fix under the row without opening it.

- **Edit** opens the add form with the server as it is: its name, command or address, variables and headers. Its keys show as saved: paste a new one to update it, or leave it. **Save and check** shows what it will run first. A project server's entry in `.strukt/mcp.json` changes too, so commit that change.
- **Remove** asks first. For a server in the repo's `.strukt/mcp.json`, pick **<project> only** (the entry stays for your teammates and doesn't wait for you here again) or **Also from the repo's .strukt/mcp.json** (a change you commit). Its keys leave your Keychain either way.

In **Settings › Connections**, each server's card has **Settings**: a new value for each secret, **Add a token or secret header** or **Add a secret variable**, **Sign in through the browser**, **Check again** and **Remove…**.

## Servers in the repo

A teammate's `.strukt/mcp.json` never starts anything on your Mac by itself. Its servers show on the Connections tab under **In the repo, waiting for you**, with the exact command or address, the secrets it will read from your Keychain, and whether it signs in through the browser. **Review and connect** confirms it on this Mac; **Not for me** hides it.

Strukt confirms exactly the entry you were shown: if the file changes while the dialog is open, nothing is confirmed and you see the new entry first. Strukt remembers the entry you confirmed. When a pull changes it, the server shows **Changed in the repo** and is left out of sessions until you confirm it again. A server removed from the repo shows **Removed from the repo**.

Each entry is read on its own, so one mistake never hides the others. An entry that isn't valid shows under **In the repo, with mistakes** with what is wrong, like `headers.X-Token: X-Token looks like a secret`. A confirmed server whose entry can't be read shows **Can't read its entry in the repo** and is left out of sessions until the file is fixed. When the whole file isn't valid JSON, the tab says so, and Strukt doesn't write to it until you fix it.

## Signing in (OAuth)

Remote servers that need a sign-in open your browser. Linear's card in Settings › Connections has **Connect Linear…**, whose **Sign in through MCP** which adds Linear's hosted server (`https://mcp.linear.app/mcp`) as a tracker and signs in, with no API key or OAuth app of your own. Strukt maps it as it connects, so its issues load in Work right away. Linear through its MCP server is Ready: its **What it gives you** says it was tested with Strukt, and Linear's card says Ready once signed in that way. After it connects, sign in from its card. Adding a remote server, pick **Sign-in › In the browser**, the default. It is picked already for a server from the registry that asks for no key, or takes one only as an option. A server added without it can still sign in from its settings.

The token goes to your Keychain. Strukt refreshes it before it runs out, every few minutes in the background, so a space's agent always starts with a fresh one. Strukt's own calls (dashboards, Work) get a fresh token on the next call when one runs out mid-way. A session that is already running keeps the token it started with: when it runs out there, the server's tools fail in that session until it starts again, and the next start reads the fresh one. A server whose sign-in ran out shows **Needs a sign-in** or **Needs a new token**. Each sign-in registers Strukt with the server again when it needs to, so signing in a second time works like the first.

While a sign-in waits for you, the card shows its link. **Browser didn't open?** Use **Copy link** and open it yourself. Signed in on another device? Paste the address the browser ended on (it starts with `http://127.0.0.1:`) and click **Finish sign-in**. The sign-in waits 5 minutes. **Stop waiting** ends it at once.

Before the browser opens, Strukt loads the sign-in page once. When the service answers it with an error (like a 401 for a user or token it doesn't know), the sign-in fails right away with a plain reason, such as “Better Stack rejected the sign-in: user or token not found”, and the next step. Strukt never shows the service's raw answer, which may hold details about your account.

When a server can't sign you in through the browser, the error says why. If the service gives you an API key or token, add it in the server's settings with **Add a token or secret header** as `Authorization` instead.

A tool that answers with an error, like `Issue #401 not found`, is shown in its own words. When a server's error repeats its own key or token, Strukt takes the value out before it shows or keeps the error. The server's connection refusing Strukt (an HTTP 401 or 403), or a tool that answers "unauthorized" or "invalid API key", marks it as needing a sign-in or a key.

A server that has only resources, and no tools, connects with no tools. One that lists more tools than Strukt reads says so on its card.

## Status

A server shows the same state everywhere: Settings › Connections, the project's Connections and Overview, dashboards and the chats. Each state that blocks it comes with its reason and one fix:

- **Needs uv** or **Needs Node.js**: its program isn't installed. **Install uv…** opens Terminal on the install. When you come back to Strukt it checks the server again by itself. Strukt looks the program up again on every start, in Homebrew, `~/.local/bin` and your terminal's PATH, so it never shows a stale “not installed”.
- **Needs its API key**: paste it in the field shown, saved to your Keychain.
- **Needs a sign-in**: sign in through the browser, or add a token as a header.
- **Key doesn't work**: **Update key**, or use the value from a project env file.
- **No key set**: the server runs with no key and comes back unauthorized. Add the variable it reads.
- **Not answering**: with what the server said, and **Check again**.
- **Turned off**, **Off for this project**, **Changed in the repo**: with the switch or the review.

The card also shows its logo, its command or address, its sign-in, tools and, once mapped, what Strukt uses it as. **Explore this server** shows its tools in place, with **Make a dashboard**. A tracker that isn't mapped yet has **Map it**. The rest is in the menu beside its status: **Map to a kind**, **Turn off**, **Settings**.

## Mapping a server to a kind

Pick a server's **Category** (tracker, code host, design, observability, CMS, email, docs, database, messaging, other). For a kind Strukt has a screen for, **Map to a kind** matches the server's tools to what that kind needs and shows the fit, like 4 of 5 tracker actions found. You check it and click **Use this mapping**. A tracker server mapped this way puts its items in Work next to Linear's. Tools that aren't mapped still reach agents as they are.

A tracker server is mapped as part of connecting. For a hosted server Strukt knows, like Linear's, it uses the tool names that service has, checked against the tools the server lists. For others it goes by the tool names. When every tracker action is found, the mapping is used at once and Work fetches the items. When something is unclear, the card shows **Not mapped yet** with what Strukt found, and **Map it** lets you check and confirm it. Work and the project page show **Map it** too, until it is mapped. From the command line: `strukt mcp auto-map --id <server>`.

A mapped tracker is a tracker like any other: link it to a project on the project's **Work items** settings tab, with its teams.

To check a tracker end to end, set aside an issue assigned to you and run `strukt connections check-tracker --provider-id <tracker> --key <KEY-1> --confirmed true`. The engine reads the issue, moves it, comments, and changes its priority, title and assignee. Then it puts everything back and lists each step. It never assigns the issue to someone else. Add `--read-only` to only read the issue and change nothing.

## Screens that use MCP tools

- **Spaces**: each work session, and the space's AI mode, which uses the same session, with the servers that reach the project.
- **The project chat**: the project's servers, and their setup cards.
- **Home**: the app-wide servers in its chat. Home's cards and tools read every server's state.
- **Work**: a tracker server mapped to a kind puts its items there, next to Linear's.
- **Dashboards**: sources call read-only tools and read resources, in a project or in Home for app dashboards. The builder samples them.
- **Settings › Connections** and a project's **Connections**: each server's card, with **What it gives you** and **Explore this server**.
- **The project's Overview**: its servers' states.

## Reaching tools through code

**Settings › AI › Reach MCP tools through code** is experimental and off by default. With **Home and chats**, Home and project chats reach their servers through code. With **Everywhere**, spaces do too.

The AI then writes a few lines of JavaScript that call several tools, filters what they give back and keeps only what it needs. It sees each server's tool names up front and reads a tool's details only when it uses it. That saves context when servers have many tools.

The code runs in a sandbox on your Mac with no network, no files and no other programs. It never sees a server's keys or sign-in: Strukt makes each call itself. Each call asks exactly as the same tool would without code: in a space, a tool from your servers shows an approval card until you allow it for good, and the code waits for your answer. Each call shows in Activity like any other. A run stops after 2 minutes (time on a card doesn't count), 100 tool calls or 256 MB.

A chat picks up the change on its next message. A space picks it up when its next session starts.

## From the command line

```sh
strukt mcp list                        # each server, its state and why
strukt mcp profile --id <server>       # what it gives you
strukt mcp project --project-id <id>   # servers waiting for you, each with its hash
strukt mcp confirm-from-repo --project-id <id> --key <key> --hash <hash> --confirmed
strukt mcp sign-in --id <server>
strukt mcp set-for-project --input '{"id":"<server>","projectId":"<id>","enabled":false}'
```

Every command is in the [command line reference](reference/cli.md#strukt-mcp).

## Strukt as an MCP server

An agent outside Strukt, running in your own terminal, can reach your spaces through MCP. It is off until you turn on **Settings › Advanced › Strukt as an MCP server** (`advanced.mcpServer`). Then add Strukt to that agent's MCP servers as a stdio server whose command is `strukt mcp-server serve`.

It gets five tools and nothing else:

- `spaces_list`, `spaces_timeline`, `spaces_listening` and `ai_timeline` read your spaces, what happened in them, what they listen on and their conversation. They answer at once.
- `spaces_message` sends a message to a space's AI. It never goes by itself: a card in that space's **Needs you** shows the message and the agent's name, and it goes only when you allow it.

These follow the same rules as Home: what Home may only ask about asks you here too, and what Home may never do isn't offered. The command talks to the engine over its socket like any `strukt` command, so nothing listens on the network. Turning the setting off stops every call at once. `strukt mcp-server tools` lists the tools while it is on.
