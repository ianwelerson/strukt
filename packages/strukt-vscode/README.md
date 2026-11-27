# @strukt/strukt-vscode

Strukt's built-in VS Code extension. It ships with the editor frame (`apps/editor-frame`), is registered with `registerExtension(MANIFEST, ExtensionHostKind.LocalProcess, { system: true })` and runs in the frame's own in-page extension host, next to the workbench. It never comes from a gallery.

## The channel to Strukt

The extension holds no token and talks to no server. `createChannel` sends requests to the frame's parent (the app window) and takes answers only from it:

```
extension ──request──▶ frame (window.parent.postMessage) ──▶ app window
                                                              │ parseExtRequest: known method, exact params
                                                              │ adds the frame's own space id
                                                              ▼
                                         window.strukt (bridge) ──▶ Electron main (checks again) ──▶ daemon
```

- `src/protocol.ts` is the contract: the methods (`ExtMethods`), their params and results, and `parseExtRequest`, which the app runs on every request. A request can't name a space, a path outside the space, or a method that isn't listed.
- Answers go back with `postMessage(…, 'strukt-editor://<space>')`, to that frame's origin only.
- `ai.draft` puts text in the space's AI message box. Nothing is sent to the AI without you.

## Commands

| Command                                                 | What it does                                                |
| ------------------------------------------------------- | ----------------------------------------------------------- |
| `strukt.sendSelectionToAi`                              | Puts the selection, with its file and lines, in the AI box. |
| `strukt.askAboutFile`                                   | Puts "About `<file>`:" in the AI box.                       |
| `strukt.refresh`                                        | Reloads the AI changes. The app may run it.                 |
| `strukt.turnDiff`                                       | Opens the latest turn's diff. The app may run it.           |
| `strukt.keepHunk`, `strukt.revertHunk`, `strukt.askWhy` | Keep, revert or ask about one AI hunk (from its bar).       |

The app may run only the commands in `HOST_CALLABLE` (and the frame's own allowlist in `apps/editor-frame/src/host.ts`).

## AI changes (D5.5)

`src/changes.ts` shows what the AI changed, from `changes.hunks` (refreshed every 5 s, on save and when the app says so):

- **Source control:** a provider titled "<agent>'s changes" (the mock's "Claude's changes") with two groups: "This turn (turn N)" and "Earlier turns". Clicking a file opens it at its first AI hunk.
- **In the editor:** the AI's lines get the diff editor's inserted-line background. A removed block gets a line above where it was. Hovering shows what the AI replaced. Above each hunk, a CodeLens bar: "◆ Claude changed this in turn 4 | Keep | Revert | Ask why" (the mock's agent bar). A hunk you edited since says so and has no Revert.
- **Revert** saves your unsaved edits to the file first, then asks Strukt to put back only that hunk's removed lines. **Keep** stops showing it. **Ask why** puts a question in the AI box.
- **Turn diff** (`strukt.turnDiff`, also in the source control title bar) opens VS Code's multi-file diff of the latest turn, reading each side from Strukt's copies (`strukt-turn:` documents).

How Strukt finds the hunks, and why Revert never touches your lines, is in `packages/core/src/ai/hunks.ts`.

## Run tab

The panel's Run tab (`runView` in `src/views.ts`) shows the project's run command (`commands.run`) in this space: Run, Stop and Restart in its title bar, the output below (polled through `run.status`, only new lines). The daemon runs it (`apps/daemon/src/run.ts`) in the space's folder with `PORT` set to the space's first port, in its own process group, so it keeps running when the editor sleeps and stops with the daemon.

When the latest turn ends with changes, the extension opens its "Turn N changes" tab (`turnFinished` in `src/changes.ts`).

## Tests

`pnpm --filter @strukt/strukt-vscode test` runs against a fake `vscode` API (`test/fake-vscode.ts`). The packaged-app e2e (`apps/desktop/e2e/editor.spec.ts`) checks that it starts in a real workbench.
