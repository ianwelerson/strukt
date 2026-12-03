# Strukt Editor

VS Code for the workspace in focus, in an Orca tab: VSCodium's web server, extensions from Open VSX, following Orca's theme. Part of [Strukt for Orca](../../../docs/user/orca/README.md).

**Alpha.** It works end to end, and it may still change. Feedback and bug reports are welcome in the [repo's issues](https://github.com/ianwelerson/strukt/issues).

Guide: [Strukt Editor](../../../docs/user/orca/editor.md). Access it asks for: [reference](../../../docs/user/orca/reference.md#strukt-editor).

## Develop

```bash
pnpm --filter @strukt/orca-editor build      # dist/: the worker and the VS Code panel
pnpm orca:test editor
orca plugin dev load plugins/orca/editor
```

`src/worker.ts` installs the pinned server on demand (checked against its SHA-256), runs it, opens its tabs and writes the theme file its bridge extension reads. Data lives in `~/Library/Application Support/strukt-orca/editor`.
