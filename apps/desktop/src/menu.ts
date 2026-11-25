import { SHORTCUTS, type AppCommand, type Shortcut } from '@strukt/shared';
import type { MenuItemConstructorOptions } from 'electron';

/** "⌃⌘N" style match → Electron accelerator ("Ctrl+Cmd+N"). */
export function toAccelerator(match: Shortcut['match']): string {
  const parts = [
    match.ctrl && 'Ctrl',
    match.meta && 'Cmd',
    match.alt && 'Alt',
    match.shift && 'Shift',
  ].filter(Boolean);
  const key = match.key.length === 1 || /^f\d+$/.test(match.key) ? match.key.toUpperCase() : match.key;
  return [...parts, key].join('+');
}

const item = (id: AppCommand, send: (c: AppCommand) => void): MenuItemConstructorOptions => {
  const s = SHORTCUTS.find((x) => x.id === id)!;
  return { id, label: s.label, accelerator: toAccelerator(s.match), click: () => send(id) };
};

/** The macOS menu bar. Every Strukt command comes from the shortcut registry. */
export function menuTemplate(appName: string, send: (c: AppCommand) => void): MenuItemConstructorOptions[] {
  return [
    {
      label: appName,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        item('settings', send),
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'File',
      submenu: [item('newSpace', send), item('newBrief', send), { type: 'separator' }, { role: 'close' }],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        item('switcher', send),
        item('sidebar', send),
        item('focus', send),
        item('nextArea', send),
        item('prevArea', send),
        item('aiMode', send),
        item('overview', send),
        item('terminal', send),
        item('prPanel', send),
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
    { role: 'help', submenu: [item('help', send)] },
  ];
}
