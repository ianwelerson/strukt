/**
 * A project's editor setting (ADR 0035): Auto, On or Off, the languages found in its files and,
 * in Auto, the note that suggests turning the editor off when none of them has editor tooling.
 * Used on the project page and in the project's Editor settings.
 */
import { Button, IconButton } from '@strukt/ui-kit';
import { Lightbulb, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useWorkspace } from '../data/workspace';
import styles from './EditorFit.module.css';

export type EditorMode = 'auto' | 'on' | 'off';
export type EditorTier = 'native' | 'setup' | 'limited';

/** What `editor.fit` returns. */
export interface EditorFit {
  projectId: string;
  mode: EditorMode;
  source: 'default' | 'app' | 'project' | 'space';
  off: boolean;
  languages: { id: string; label: string; tier: EditorTier; from: string }[];
  suggestOff: boolean;
  dismissed: boolean;
  /** Show the note: Auto, nothing with tooling, not dismissed. */
  note: boolean;
}

/** Each tier in plain words, as docs/testing/languages.md puts it. */
export const TIER_WORDS: Record<EditorTier, string> = {
  native: 'full tooling',
  setup: 'needs its extension',
  limited: 'no tooling',
};

const errorText = (e: unknown) => (e instanceof Error ? e.message.replace(/^.*?Error: /, '') : String(e));

/** "Python", "Go and Rust", "Go, Python and Rust". */
export const languageList = (labels: readonly string[]): string =>
  labels.length < 2 ? (labels[0] ?? '') : `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}`;

/** The note's text: which languages, and what turning the editor off does. */
export function suggestionText(fit: Pick<EditorFit, 'languages'>): string {
  const names = languageList(fit.languages.map((l) => l.label));
  return `The editor has no tooling for ${names} in our tests. Turning it off saves memory, and the AI works on the code either way.`;
}

/** Reads a project's editor fit; `setMode` saves the project's own value and refreshes spaces. */
export function useEditorFit(projectId: string) {
  const [fit, setFit] = useState<EditorFit | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () =>
      window.strukt
        ?.query<EditorFit>('editor.fit', { projectId })
        .then((f) => {
          setFit(f);
          setError(null);
        })
        .catch((e: unknown) => setError(errorText(e))),
    [projectId],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
    await load();
    // Spaces read `editorOff` from the space list.
    await useWorkspace.getState().refresh();
  };
  return {
    fit,
    error,
    reload: load,
    setMode: (mode: EditorMode) =>
      run(() =>
        window.strukt!.write('settings.set', {
          key: 'editor.mode',
          value: mode,
          scope: { scope: 'project', id: projectId },
        }),
      ),
    dismiss: () => run(() => window.strukt!.write('editor.dismissOffSuggestion', { projectId })),
  };
}

/** The dismissible suggestion to turn the editor off. Never turns it off by itself. */
export function EditorOffSuggestion({
  fit,
  onTurnOff,
  onDismiss,
}: {
  fit: EditorFit;
  onTurnOff: () => void;
  onDismiss: () => void;
}) {
  if (!fit.note) return null;
  return (
    <div className={styles.note} role="status">
      <Lightbulb size={16} aria-hidden />
      <span className={styles.text}>{suggestionText(fit)}</span>
      <Button size="sm" onClick={onTurnOff}>
        Turn the editor off
      </Button>
      <IconButton label="Dismiss" icon={<X size={14} />} onClick={onDismiss} />
    </div>
  );
}

/** "TypeScript (full tooling), Python (no tooling)", or that none was found. */
export function languagesLine(fit: Pick<EditorFit, 'languages'>): string {
  if (!fit.languages.length) return 'No languages found in the project’s files.';
  return fit.languages.map((l) => `${l.label} (${TIER_WORDS[l.tier]})`).join(', ');
}

/** What the current value means for spaces, in one line. */
export function modeLine(fit: Pick<EditorFit, 'mode'>): string {
  if (fit.mode === 'off') return 'Spaces open in AI mode. No editor starts for them.';
  return 'Spaces have the editor.';
}
