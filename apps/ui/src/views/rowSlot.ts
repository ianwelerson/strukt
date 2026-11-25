import { create } from 'zustand';

/**
 * The right end of each space's row (Window v3): the element a view puts its own controls in,
 * by space. The row registers it with a ref; the AI view renders its chapter controls there.
 */
export const useRowSlot = create<{
  slots: Record<string, HTMLElement | null>;
  set: (spaceId: string, el: HTMLElement | null) => void;
}>((set, get) => ({
  slots: {},
  set: (spaceId, el) => {
    if (get().slots[spaceId] === el) return;
    set({ slots: { ...get().slots, [spaceId]: el } });
  },
}));
