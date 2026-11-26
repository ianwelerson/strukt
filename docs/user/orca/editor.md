# Strukt Editor

Strukt Editor opens VS Code for the workspace in focus, in an Orca tab. It's the open-source VS Code (VSCodium's web server), with extensions from Open VSX.

![The VS Code panel.](images/panel-editor.png)

- **Open:** the panel, the command **Strukt: Open this workspace in VS Code**, or <kbd>⌘</kbd> <kbd>⌥</kbd> <kbd>E</kbd>. A second open focuses the tab it already has.
- **First open:** the server downloads once and is checked against its SHA-256 before it runs.
- **One VS Code server** serves every workspace you open, each in its own tab. It stops after it sits idle for the time in Settings, and the Strukt plugin counts it for memory. Idle ones sleep when memory is tight.
- **Theme:** it follows Orca's light or dark theme and its fonts.
