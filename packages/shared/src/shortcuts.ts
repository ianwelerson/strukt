/**
 * Keyboard shortcuts, in one registry so menus, tooltips, docs and the key handler agree.
 * Strukt's own actions use ⌃⌘ so they never collide with VS Code's defaults.
 */
export interface Shortcut {
  id: string;
  label: string;
  /** Display form, e.g. "⌃⌘N". */
  keys: string;
  match: { key: string; meta?: boolean; ctrl?: boolean; shift?: boolean; alt?: boolean };
}

export const SHORTCUTS = [
  { id: 'switcher', label: 'Switch to a space or view', keys: '⌘K', match: { key: 'k', meta: true } },
  { id: 'sidebar', label: 'Fold the sidebar to the rail', keys: '⌘B', match: { key: 'b', meta: true } },
  { id: 'focus', label: 'Focus mode', keys: '⌘.', match: { key: '.', meta: true } },
  {
    id: 'nextArea',
    label: 'Next area of the window',
    keys: 'F6',
    match: { key: 'f6' },
  },
  {
    id: 'prevArea',
    label: 'Previous area of the window',
    keys: '⇧F6',
    match: { key: 'f6', shift: true },
  },
  { id: 'newSpace', label: 'New space', keys: '⌃⌘N', match: { key: 'n', meta: true, ctrl: true } },
  {
    id: 'newBrief',
    label: 'New brief',
    keys: '⌃⌘⇧N',
    match: { key: 'n', meta: true, ctrl: true, shift: true },
  },
  { id: 'settings', label: 'Settings', keys: '⌘,', match: { key: ',', meta: true } },
  {
    id: 'aiMode',
    label: 'Switch between Editor and AI',
    keys: '⌃⌘A',
    match: { key: 'a', meta: true, ctrl: true },
  },
  {
    id: 'overview',
    label: 'Space overview',
    keys: '⌃⌘O',
    match: { key: 'o', meta: true, ctrl: true },
  },
  {
    id: 'terminal',
    label: 'Terminal in the space',
    keys: '⌃⌘T',
    match: { key: 't', meta: true, ctrl: true },
  },
  {
    id: 'prPanel',
    label: 'Pull request',
    keys: '⌃⌘P',
    match: { key: 'p', meta: true, ctrl: true },
  },
  { id: 'help', label: 'Strukt help', keys: '⌘?', match: { key: '?', meta: true, shift: true } },
] as const satisfies readonly Shortcut[];

export type ShortcutId = (typeof SHORTCUTS)[number]['id'];

export interface KeyLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

/** The shortcut a key event triggers, if any. Modifiers must match exactly. */
export function matchShortcut(e: KeyLike): ShortcutId | undefined {
  const key = e.key.toLowerCase();
  const hit = SHORTCUTS.find(
    (s) =>
      s.match.key === key &&
      Boolean((s.match as Shortcut['match']).meta) === e.metaKey &&
      Boolean((s.match as Shortcut['match']).ctrl) === e.ctrlKey &&
      Boolean((s.match as Shortcut['match']).shift) === e.shiftKey &&
      Boolean((s.match as Shortcut['match']).alt) === e.altKey,
  );
  return hit?.id;
}

/** ⌃1 to ⌃9 jump to the nth space. Returns the zero-based index. */
export function matchSpaceJump(e: KeyLike): number | undefined {
  if (!e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return undefined;
  const n = Number(e.key);
  return Number.isInteger(n) && n >= 1 && n <= 9 ? n - 1 : undefined;
}

export const shortcutKeys = (id: ShortcutId): string => SHORTCUTS.find((s) => s.id === id)!.keys;
