import { create } from 'zustand';

/**
 * Text waiting to go into a space's message box: from "Use as source", or from the editor
 * ("Send selection to AI", "Ask why"). It is only put in the box; you edit and send it.
 */
interface DraftsState {
  drafts: Record<string, { text: string; n: number }>;
  put(spaceId: string, text: string): void;
}

export const useDrafts = create<DraftsState>()((set) => ({
  drafts: {},
  put: (spaceId, text) =>
    set((s) => ({
      drafts: { ...s.drafts, [spaceId]: { text, n: (s.drafts[spaceId]?.n ?? 0) + 1 } },
    })),
}));
