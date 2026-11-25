import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Fixes Strukt applies to the pinned editor server's code as it installs it (and to an install
 * from before a fix). Each is an exact text swap in `out/server-main.js` of the pinned build: a
 * new pin that no longer has the text fails `serverPatches.test.ts`, so a fix is never lost
 * quietly.
 */
/** How long a sleeping editor's terminals wait for it to wake: 8 hours. */
export const TERMINAL_GRACE_MS = 8 * 60 * 60_000;

export interface ServerPatch {
  name: string;
  why: string;
  find: string;
  replace: string;
}

export const SERVER_PATCHES: readonly ServerPatch[] = [
  {
    name: 'end-session-watches',
    why:
      "When an editor's connection ends (a space's editor sleeps, or its window goes away), the " +
      "server's file system channel disposed that session's watcher but kept the session's watch " +
      "requests, and the watcher's file watches stayed open (they close only on an update that " +
      'disposing cancels). Each editor that slept kept its whole session alive: the closed socket ' +
      "with its compression buffers and an open file per watched file. Now the session's requests " +
      'are dropped and its watches stopped.',
    find: 'onDidRemoveLastListener:()=>{gn(this.sessionToWatcher.get(n)),this.sessionToWatcher.delete(n)}',
    replace:
      'onDidRemoveLastListener:()=>{let w=this.sessionToWatcher.get(n);' +
      'for(let[k,d]of this.watchRequests)k.startsWith(n)&&(gn(d),this.watchRequests.delete(k));' +
      'try{w?.fileWatcher?.nonRecursiveWatcher?.watcher?.stop?.()?.catch?.(()=>{})}catch{}' +
      'gn(w),this.sessionToWatcher.delete(n)}',
  },
  {
    name: 'terminal-grace',
    why:
      "A space's terminals live in the server's terminal host. When an editor sleeps (it leaves " +
      'the warm pool) its connection ends, and the terminal host shut its terminals down after ' +
      "the server's reconnection grace time, the 30 s Strukt sets so a sleeping editor's " +
      'extension host goes away soon. Terminals are yours and stay through a space switch (R3-4), ' +
      'so the terminal host waits for the editor to wake for up to 8 hours instead. Archiving the ' +
      'space stops them sooner.',
    find:
      'VSCODE_RECONNECT_GRACE_TIME:this._reconnectConstants.graceTime,' +
      'VSCODE_RECONNECT_SHORT_GRACE_TIME:this._reconnectConstants.shortGraceTime',
    replace:
      `VSCODE_RECONNECT_GRACE_TIME:Math.max(this._reconnectConstants.graceTime,${TERMINAL_GRACE_MS}),` +
      `VSCODE_RECONNECT_SHORT_GRACE_TIME:Math.max(this._reconnectConstants.shortGraceTime,${TERMINAL_GRACE_MS})`,
  },
];

export interface PatchResult {
  /** Patches applied now or already in place. */
  applied: string[];
  /** Patches whose text this build doesn't have. */
  missing: string[];
}

/** Applies the server patches to the REH in `dir`, in place. Safe to run again. */
export function patchServer(dir: string, patches: readonly ServerPatch[] = SERVER_PATCHES): PatchResult {
  const file = join(dir, 'out', 'server-main.js');
  const result: PatchResult = { applied: [], missing: [] };
  if (!existsSync(file)) return { applied: [], missing: patches.map((p) => p.name) };
  const before = readFileSync(file, 'utf8');
  let code = before;
  for (const patch of patches) {
    if (code.includes(patch.replace)) result.applied.push(patch.name);
    else if (code.split(patch.find).length === 2) {
      code = code.replace(patch.find, () => patch.replace);
      result.applied.push(patch.name);
    } else result.missing.push(patch.name);
  }
  if (code !== before) writeFileSync(file, code);
  return result;
}
