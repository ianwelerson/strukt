import { useCallback, useEffect, useState } from 'react';
import { create } from 'zustand';
import { useUi } from '../store';

/** One of a space's terminals (ADR 0064), as the engine lists it. */
export interface TerminalItem {
  id: string;
  spaceId: string;
  title: string;
  pid: number;
  /** The program running in it now (`node`), or null while the shell waits. */
  running: string | null;
  startedAt: number;
}

/** How often an open dock asks what runs in its terminals. */
export const TERMINALS_POLL_MS = 2_000;

/** Bumped after an open or close, so every dock of the space reads the list again. */
const useTerminalsBump = create<{ n: number; bump: () => void }>((set, get) => ({
  n: 0,
  bump: () => set({ n: get().n + 1 }),
}));

/** Whether this window can run terminals: the engine is there and streams them. */
export const terminalsAvailable = (): boolean =>
  typeof window !== 'undefined' && typeof window.strukt?.attachTerminal === 'function';

/** Reads the space's terminals. */
const listOf = (spaceId: string): Promise<TerminalItem[]> =>
  (window.strukt?.query<TerminalItem[]>('terminals.list', { spaceId }) ?? Promise.resolve([]))
    .then((list) => (Array.isArray(list) ? list : []))
    .catch(() => []);

/** The space's terminals, read again while the dock is open, and after each open or close. */
export function useSpaceTerminals(spaceId: string, polling: boolean) {
  const [items, setItems] = useState<TerminalItem[] | null>(null);
  const n = useTerminalsBump((s) => s.n);
  useEffect(() => {
    let live = true;
    const load = () => listOf(spaceId).then((list) => live && setItems(list));
    void load();
    const timer = polling ? setInterval(load, TERMINALS_POLL_MS) : undefined;
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [spaceId, polling, n]);
  const reload = useCallback(() => {
    useTerminalsBump.getState().bump();
  }, []);
  return { items, reload };
}

/** Starts a terminal in the space and shows it in the dock. Resolves with it, or null. */
export async function openSpaceTerminal(
  spaceId: string,
  options: { cols?: number; rows?: number; command?: string[]; title?: string } = {},
): Promise<TerminalItem | null> {
  if (!terminalsAvailable()) return null;
  const ui = useUi.getState();
  ui.setTerminalDock(spaceId, true);
  const made = await window.strukt!.write<TerminalItem>('terminals.open', {
    spaceId,
    cols: options.cols ?? 100,
    rows: options.rows ?? 24,
    ...(options.command ? { command: options.command } : {}),
    ...(options.title ? { title: options.title } : {}),
  });
  useUi.getState().setTerminalTab(spaceId, made.id);
  useTerminalsBump.getState().bump();
  return made;
}

/** Closes one of the space's terminals: what runs in it stops. */
export async function closeSpaceTerminal(spaceId: string, id: string): Promise<void> {
  await window.strukt?.write('terminals.close', { spaceId, id });
  const ui = useUi.getState();
  if (ui.terminalTab[spaceId] === id) ui.setTerminalTab(spaceId, null);
  useTerminalsBump.getState().bump();
}

/**
 * The header's Terminal button and ⌃⌘T: shows the space's dock, starting a terminal when it
 * has none, or hides it. Hiding leaves the terminals running.
 */
export function toggleTerminalDock(spaceId: string): void {
  const ui = useUi.getState();
  ui.setTerminalDock(spaceId, !ui.terminalDock[spaceId]);
}

/**
 * Shows the dock on the space's terminal. An open dock starts the first terminal itself, so
 * this never starts one too (that made two at once).
 */
export async function showSpaceTerminal(spaceId: string): Promise<void> {
  if (!terminalsAvailable()) return;
  useUi.getState().setTerminalDock(spaceId, true);
}
