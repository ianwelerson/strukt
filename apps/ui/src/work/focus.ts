import { create } from 'zustand';

/** A Work item another screen asked to show (Home's Open Work): Work scrolls to it and focuses it. */
export const useWorkFocus = create<{ id: string | null }>(() => ({ id: null }));

/** Asks Work to show one item when it opens. */
export function focusWorkItem(id: string): void {
  useWorkFocus.setState({ id });
}
