# Strukt Skills

Strukt Skills are skills for Claude. They bring Strukt's features to Claude Code and the Claude apps, and need nothing else from Strukt. Each one reads and writes the same `.strukt/` folder in your repo as Strukt for Mac and Strukt for Orca, so what you make with a skill is there when you open the repo in either one.

| Skill             | What it does                                                                                                                                 |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Strukt Dashboards | Publishes a dashboard from `.strukt/dashboards/` as a private Claude artifact that reads your connectors live, and installs as a desktop app |

## Guides

- [Install](install.md): add the skills to Claude Code, `npx skills` or claude.ai, and update them.
- [Strukt Dashboards](dashboards.md): publish a dashboard, change it, share it and install it as an app.

## What stays yours

- A dashboard page reads your data through your own connectors. It never holds a token, and the skill never writes fetched data into your repo.
- Pages publish private. Sharing one is your call, and each person who opens it sees their own data.
- Which connector reads each server, and the links your dashboards were published to, stay in `.strukt/local/`, which is never committed.
