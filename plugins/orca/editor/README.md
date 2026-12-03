# Strukt Editor

Full VS Code for the workspace you're in, one shortcut away. ⌘⌥E opens it in an Orca tab beside your agents, in Orca's theme and fonts, with extensions from Open VSX. It runs VSCodium's web server on your Mac. Part of [Strukt for Orca](../../../docs/user/orca/README.md).

**Alpha.** It works end to end, and it may still change. Feedback and bug reports are welcome in the [repo's issues](https://github.com/ianwelerson/strukt/issues).

Guide: [Strukt Editor](../../../docs/user/orca/editor.md). Access it asks for: [reference](../../../docs/user/orca/reference.md#strukt-editor).

## Develop

```bash
pnpm --filter @strukt/orca-editor build      # dist/: the worker and the VS Code panel
pnpm orca:test editor
orca plugin dev load plugins/orca/editor
```

`src/worker.ts` installs the pinned server on demand (checked against its SHA-256), runs it, opens its tabs and writes the theme file its bridge extension reads. Data lives in `~/Library/Application Support/strukt-orca/editor`.
