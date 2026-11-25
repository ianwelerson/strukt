/**
 * Servers connected in this window a moment ago, from the shared add flow. Their card opens
 * What it gives you at once and offers Make a dashboard when the server has data for one.
 */
import { create } from 'zustand';

export const useJustConnected = create<{ ids: string[] }>()(() => ({ ids: [] }));

export const markJustConnected = (id: string): void =>
  useJustConnected.setState((s) => ({ ids: [...s.ids.filter((x) => x !== id), id] }));

/** Seen: the card has shown it, so it opens like any other card next time. */
export const clearJustConnected = (id: string): void =>
  useJustConnected.setState((s) => ({ ids: s.ids.filter((x) => x !== id) }));
