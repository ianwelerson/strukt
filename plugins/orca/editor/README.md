# Strukt Editor

Full VS Code for the workspace you're in, one shortcut away. ⌘⌥E opens it in an Orca tab beside your agents, in Orca's theme and fonts, with extensions from Open VSX. It runs VSCodium's web server on your Mac. Part of [Strukt for Orca](https://docs.strukt.app/orca).

**Alpha.** It works end to end, and it may still change. Feedback and bug reports are welcome in the [repo's issues](https://github.com/ianwelerson/strukt/issues).

Guide: [Strukt Editor](https://docs.strukt.app/orca/editor). Every setting and command: [reference](https://docs.strukt.app/orca/reference#strukt-editor).

## Access and what it runs

Strukt Editor is a `trusted-worker` plugin because it runs VSCodium's web server on your Mac, which a panel alone can't do. The files in `dist/` are built, unminified, from the [source in this repo](https://github.com/ianwelerson/strukt/tree/main/plugins/orca/editor), and each release commit names the commit it was built from.

| Access           | What Strukt Editor uses it for                                     |
| ---------------- | ------------------------------------------------------------------ |
| `workspace:read` | Know which workspace is in focus, to open the editor on its folder |
| `settings:own`   | Keep the editor's settings                                         |

What the worker runs and sends:

- **VSCodium's web server (REH)**, pinned to one version. The first time you open the editor it downloads from VSCodium's GitHub releases, checks the file against a SHA-256 written in the source, unpacks it with `tar` and runs it on `127.0.0.1` only, with a random token.
- **Extensions** come from Open VSX when you install them in the editor.
- `zip` packs the small bridge extension that carries Orca's theme into the editor, and `defaults` reads macOS's light or dark appearance.

Nothing else goes over the network, and no telemetry.

## Develop

```bash
pnpm --filter @strukt/orca-editor build      # dist/: the worker and the VS Code panel
pnpm orca:test editor
orca plugin dev load plugins/orca/editor
```

`src/worker.ts` installs the pinned server on demand (checked against its SHA-256), runs it, opens its tabs and writes the theme file its bridge extension reads. Data lives in `~/Library/Application Support/strukt-orca/editor`.
