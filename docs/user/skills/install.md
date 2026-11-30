# Install Strukt Skills

Each skill is released on its own, tagged `skills-<skill>-v<version>`, from the repo's `release/skills` branch. Pick the route that fits where you work.

## Claude Code (recommended)

Claude Code has your repo, its `.strukt/` folder and the Artifact tool, so every step of a skill works there.

```text
/plugin marketplace add ianwelerson/strukt@release/skills
/plugin install strukt@strukt
```

The `strukt` plugin carries every Strukt skill. `/plugin update strukt` takes the latest release.

## npx skills

Add one skill to a project and pin it in its `skills-lock.json`:

```bash
npx skills add ianwelerson/strukt#release/skills@strukt-dashboards
```

## claude.ai

Download `strukt-dashboards-<version>.zip` from the skill's GitHub release, then upload it in claude.ai under Settings, Capabilities, Skills.

A chat in claude.ai has no repo. Paste a spec into the chat, or ask Claude to write one there, and the skill builds the page from it. Connector names and published links aren't remembered between chats.

## What each skill needs

- Node 20 or newer, for the skill's scripts. Nothing else is installed.
- The connectors a dashboard reads, connected in claude.ai Settings, Connectors.
- For Install as app: the Claude desktop app, on Mac or Windows.
