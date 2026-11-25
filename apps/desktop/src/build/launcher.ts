/**
 * The `strukt` command in a packaged app: `Contents/Resources/runtime/bin/strukt`, which
 * ~/.local/bin/strukt links to. It runs the bundled CLI with the engine helper (ADR 0024), so the
 * app binary is never run as Node. A build without the helper runs it with the app binary in Node
 * mode, as before. Written by scripts/build-runtime.mjs, which Node runs with its types stripped,
 * so this file uses plain, erasable TypeScript only.
 */
export const ENGINE_HELPER_EXECUTABLE = 'Frameworks/Strukt Engine.app/Contents/MacOS/Strukt Engine';

export function launcherScript(): string {
  return `#!/bin/sh
# The strukt command. ~/.local/bin/strukt links here. It runs the bundled CLI with the engine
# helper inside the app (or the app binary as Node in a build without it), so nothing else needs
# to be installed.
self=$0
while [ -L "$self" ]; do
  target=$(readlink "$self")
  case $target in
    /*) self=$target ;;
    *) self=$(dirname "$self")/$target ;;
  esac
done
runtime=$(cd "$(dirname "$self")/.." && pwd -P)
resources=$(dirname "$runtime")
contents=$(dirname "$resources")
export STRUKT_DAEMON_ENTRY="$runtime/dist/daemon.mjs"
export STRUKT_TUI_ENTRY="$runtime/dist/tui.mjs"
export STRUKT_EDITOR_SERVER_DIR="\${STRUKT_EDITOR_SERVER_DIR:-$resources/editor-server}"
helper="$contents/${ENGINE_HELPER_EXECUTABLE}"
if [ -x "$helper" ]; then
  # Plain Node: nothing from the environment adds code to it, as the app's fuses ensure for the app.
  unset NODE_OPTIONS ELECTRON_RUN_AS_NODE
  exec "$helper" "$runtime/dist/cli.mjs" "$@"
fi
ELECTRON_RUN_AS_NODE=1 exec "$contents/MacOS/Strukt" "$runtime/dist/cli.mjs" "$@"
`;
}
