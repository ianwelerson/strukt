import { COMPLEXITY_LEVELS, type ComplexityLevel, type ExperienceMode } from '@strukt/shared/browser';
import { create } from 'zustand';

/**
 * App settings the whole UI reads while it draws, kept in step with the daemon: loaded at start
 * and updated when you change them in Settings.
 */
export interface Prefs {
  /** Settings › AI › Show estimated cost: amounts on spaces, tiles and the status bar. */
  showCost: boolean;
  /** Settings › General › How you build: Developer, or Vibe coder (the code parts stay out of the way). */
  mode: ExperienceMode;
  /** Settings › General › Code complexity: how plain the code the AI writes is. */
  complexity: ComplexityLevel;
  /** Settings › General › Your name: what Today and Home call you. Empty leaves it out. */
  name: string;
}

const KEYS: Record<string, keyof Prefs> = {
  'ai.showCost': 'showCost',
  'experience.mode': 'mode',
  'experience.complexity': 'complexity',
  'you.name': 'name',
};

export const usePrefs = create<Prefs>(() => ({
  showCost: true,
  mode: 'developer',
  complexity: 'standard',
  name: '',
}));

/** Whether the person builds as a Vibe coder: no editor, terminal or file review, and terms explained. */
export const useVibe = (): boolean => usePrefs((s) => s.mode === 'vibe');

/** Takes the values `settings.get` returned, or one app-level setting just changed. */
export function applyPrefs(values: Record<string, unknown>): void {
  const next: Partial<Prefs> = {};
  for (const [key, value] of Object.entries(values)) {
    const name = KEYS[key];
    if (name === 'showCost' && typeof value === 'boolean') next.showCost = value;
    if (name === 'mode' && (value === 'developer' || value === 'vibe')) next.mode = value;
    if (name === 'complexity' && (COMPLEXITY_LEVELS as readonly unknown[]).includes(value))
      next.complexity = value as ComplexityLevel;
    if (name === 'name' && typeof value === 'string') next.name = value.trim().slice(0, 40);
  }
  if (Object.keys(next).length) usePrefs.setState(next);
}
