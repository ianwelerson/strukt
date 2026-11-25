import { SHORTCUTS } from '@strukt/shared';
import { describe, expect, it, vi } from 'vitest';
import { menuTemplate, toAccelerator } from './menu';

describe('menu', () => {
  it('turns registry matches into Electron accelerators', () => {
    expect(toAccelerator({ key: 'k', meta: true })).toBe('Cmd+K');
    expect(toAccelerator({ key: 'n', meta: true, ctrl: true, shift: true })).toBe('Ctrl+Cmd+Shift+N');
    expect(toAccelerator({ key: ',', meta: true })).toBe('Cmd+,');
  });

  it('puts every registry shortcut in the menu bar, and sends it when clicked', () => {
    const send = vi.fn();
    const items = menuTemplate('Strukt', send).flatMap((m) => (Array.isArray(m.submenu) ? m.submenu : []));
    for (const s of SHORTCUTS) {
      const found = items.find((i) => i.id === s.id);
      expect(found, s.id).toBeDefined();
      (found!.click as () => void)();
      expect(send).toHaveBeenLastCalledWith(s.id);
    }
  });
});
