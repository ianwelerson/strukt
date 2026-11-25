// The frame's Orca API and theme, shared by every Strukt plugin frame.
import type { OrcaFrameApi } from 'orca/frame';

export const orca = (window as unknown as { orca: OrcaFrameApi }).orca;

/** Strukt's UI kit switches on data-theme; Orca marks <html> light or dark. */
export function syncTheme() {
  document.documentElement.dataset.theme = document.documentElement.classList.contains('light')
    ? 'light'
    : 'dark';
}
