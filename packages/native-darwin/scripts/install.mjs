// Builds the addon when the package installs, on macOS only. With a binding.gyp and no install
// script, pnpm would run `node-gyp rebuild` everywhere, and the addon needs macOS headers, so
// installing the workspace on Linux (CI's checks, the site's deploy) would fail.
import { execFileSync } from 'node:child_process';

if (process.platform === 'darwin') {
  execFileSync('node-gyp', ['rebuild'], { stdio: 'inherit', shell: process.platform === 'win32' });
} else {
  console.log('@strukt/native-darwin: not macOS, skipping the native build');
}
