# 0035: The editor is optional per project

Status: accepted on 9 November 2026.

## Context

Strukt's AI, Changes view, terminal tools and the rest of the app work on code in any language. The editor's tooling does not: `docs/testing/languages.md` shows full tooling for JavaScript, TypeScript, HTML, CSS and JSON, extensions for others, and only highlighting for some (Python, Go, Rust and Vue in our runs). For a project the editor can't help with, its server and frames cost memory and give little back. The owner asked for a way to turn the editor off.

## Decision

1. **One setting, `editor.mode`: Auto (default), On or Off.** It layers like every Strukt setting (ADR 0012): app < project < space. Settings › Editor sets the app's value, a project's Editor settings and its page set the project's (kept in its `.strukt/settings.json`), and a space can set its own from the `strukt` command.
2. **Off means no editor for those spaces.** They open in AI mode. The Editor tab stays in the header, greyed out, with "Editor off for this project". `spaces.setMode` refuses Editor mode, `editor.open` refuses to start a server or return a frame for them, and `editor.warm` starts nothing when no space with a folder has the editor on. `spaces.list` carries `editorOff` per space so the window never mounts a frame for one. The editor server and its frames then never run for those spaces, so the governor has less to manage.
3. **Auto behaves as On, and may suggest Off.** `editor.fit` reads the project's languages on this Mac from its files: the skills stack detection (`detectStack`) plus a few root markers (`package.json`, `CMakeLists.txt` and the like). Each language has a tier from languages.md (`packages/editor/src/languages.ts`). When every language found is in the "no tooling" tier, a note suggests turning the editor off, on the project page and in the project's Editor settings. It never turns the editor off by itself. **Dismiss** hides it for that project (`editor.dismissOffSuggestion`, kept in the database, not in the repo).
4. **Files still open somewhere useful.** In AI mode with the editor off, a file the AI names opens in the Changes view's diff, which says when the file has no changes. **Open in editor**, **Open editor** and **Take over** (which runs in the editor's terminal) are hidden. Nothing is sent to a frame that doesn't exist.

## Consequences

- languages.md and `languages.ts` hold the same tiers. A new run that changes a language's tier changes both.
- A project with the editor off has no editor terminal and no Take over. The AI still runs commands in the space, and `strukt run` starts the project's run command.
- Turning the editor on again needs no restart: the space list updates and the Editor tab works again, with each space's remembered mode.
