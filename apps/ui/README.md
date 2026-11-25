# Strukt UI

Strukt for Mac's React renderer: the shell (title bar, sidebar, status bar, switcher) and every view. It runs inside the desktop app; `pnpm --filter @strukt/ui dev` also serves it in a browser at http://localhost:5310 for quick checks.

In the app it reads from the engine through `window.strukt` (the preload bridge). In a plain browser it shows sample data: `src/data/sample.ts` for projects and spaces, and `src/ai/sample.ts`, a stand-in for the AI procedures that simulates turns without calling any AI service.

## Projects

- `src/projects/AddProject.tsx`: Add a project (sidebar +). Repository (the folder picker in the desktop app; the main process opens it, so a window can only add a repo you picked), Projects (each app of a monorepo plus the whole repo, with icons, names you can change and the ones already added marked), Commands (setup, run and checks read from package.json, editable) and Review. Settings are saved locally; saving them in the repo comes later.
- Project icons: a favicon is loaded on demand with `projects.icon` (a data URL); projects that share a favicon show a letter badge; without one, a colored letter.

## Spaces

- `src/projects/NewSpace.tsx`: New space (⌃⌘N from the shortcut registry, or + on a project row). Name, project, based on (an environment, or stacked on another space), branch (made from the name and ticket, editable), ticket (optional), opens in Editor or AI, and the first prompt: Start (the brief goes to the AI), Set up and wait (the AI explains and stops) or Blank. Create and open records the space and opens it at once; setup goes on in the engine.
- `src/views/SpaceScreen.tsx`: the space header (ticket chip or Link ticket, status, Editor or AI, Space details, and More: Rename, Link a ticket, Archive or Restore) and its body: setting up with the current step, setup failed with the error and Retry, archived with Restore, or the editor and AI. Space details is the mock's Space panel (project, ticket, branch, base, environment, ports, folder).
- `src/shell/WelcomeBack.tsx`: after a crash, lists the spaces that were paused and offers Continue all or Keep paused.
- The sidebar lists projects from the engine with + New space in each, and History shows archived spaces. While a space sets up the workspace store re-reads every second.

## Spaces and AI

- `src/ai/AiSpace.tsx`: a space's main area. **Editor mode** puts the editor (D4) in the middle and the AI panel on the right. **AI mode** centers the conversation and shows the **Changes** list on the right; clicking a file opens its diff over the chat (Esc goes back, Open in editor switches modes). The mode is switched in the space header or with ⌃⌘A and remembered per space by the engine (`spaces.setMode`).
- `src/ai/Timeline.tsx`: your messages, the agent's, tool calls folded into "Show the work", questions, errors, and the working row (spinner, last step, elapsed time).
- `src/ai/Composer.tsx`: Enter sends, Shift+Enter adds a line. During a turn a message waits for the turn to end; ⌥↩ or Send now hands it to the running turn, and Take it back puts it in the box again. Only Stop ends a turn. The model picker sets model and effort; the ring shows how full the context is.
- `src/ai/Chapters.tsx`: the chapter menu (read old chapters, search them, Compact), New chapter with a handover the small model drafts and you edit (optionally carrying the last 5 messages), and, under a closed chapter, Ask about it (a read-only copy of its session answers) and Use as source. Above 70% context a bar suggests a new chapter.
- `src/ai/useAi.ts`: polls `ai.timeline` with the last sequence number it has (fast while a turn runs), so text streams in and the panel catches up after the app was closed.

## Tests

`test/spaces.test.tsx` creates, retries, renames, archives and restores spaces and answers Welcome back against the real engine, with real worktrees in a temp folder. `test/projects.test.tsx` runs Add a project against the real engine and a real git repo in a temp folder.

`test/ai.test.tsx` and `test/chapters.test.tsx` run the AI screens against the real engine stack: core over an in-memory database, the router called in-process and the scripted FakeProvider (`test/engine.ts`). No test spends tokens.
