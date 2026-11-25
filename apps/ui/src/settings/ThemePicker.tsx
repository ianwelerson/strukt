import { Button, Dialog, Input, Label, Meta, Spinner } from '@strukt/ui-kit';
import clsx from 'clsx';
import { Check } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { refreshEditorFrames } from '../editor/EditorFrames';
import { cleanMessage, useEditorPool } from '../editor/pool';
import { applyThemeState } from '../editorTheme';
import styles from './ThemePicker.module.css';

/** A theme you can pick (`editor.theme`'s `themes`). */
export interface ThemeInfo {
  name: string;
  label: string;
  kind: 'dark' | 'light';
  contrast: boolean;
  extension: string | null;
  swatch: { bg: string; fg: string; accent: string };
}

/** The theme for the app and every editor, as the engine says (`editor.theme`). */
export interface ThemeState {
  name: string;
  label: string;
  source: 'default' | 'imported' | 'chosen';
  kind: 'dark' | 'light';
  installed: boolean;
  colors: Record<string, string>;
  themes: ThemeInfo[];
  offer: { name: string; extension: string | null; installed: boolean } | null;
}

/** A theme extension on Open VSX (`editor.searchThemes`). */
export interface ThemeExtension {
  id: string;
  name: string;
  publisher: string;
  description: string;
  version: string;
  downloads: number;
  installed: boolean;
}

const errorOf = (e: unknown) =>
  cleanMessage(e instanceof Error ? e.message : String(e)).replace(/^.*?Error: /, '');

/** Where the theme came from, in a few words. */
export function themeSourceText(state: Pick<ThemeState, 'source' | 'installed'>): string {
  const from =
    state.source === 'chosen'
      ? 'Your choice.'
      : state.source === 'imported'
        ? 'From VS Code.'
        : 'Strukt’s default.';
  return state.installed ? from : `${from} It installs from Open VSX when the editor first starts.`;
}

const kindText = (t: Pick<ThemeInfo, 'kind' | 'contrast'>) =>
  `${t.kind === 'light' ? 'Light' : 'Dark'}${t.contrast ? ', high contrast' : ''}`;

const installs = (n: number) =>
  n >= 1_000_000
    ? `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M installs`
    : n >= 1000
      ? `${Math.round(n / 1000)}k installs`
      : `${n} install${n === 1 ? '' : 's'}`;

/** A theme's look in small: its background with its text and accent on it. */
export function Swatch({ swatch, className }: { swatch?: ThemeInfo['swatch']; className?: string }) {
  return (
    <span
      className={clsx(styles.swatch, !swatch && styles.swatchEmpty, className)}
      // A preview of another theme's colors: data, not the app's tokens.
      style={swatch ? { background: swatch.bg } : undefined}
      aria-hidden="true"
    >
      {swatch ? (
        <>
          <i style={{ background: swatch.fg }} />
          <i style={{ background: swatch.accent }} />
        </>
      ) : null}
    </span>
  );
}

/** Reads the theme from the engine; `apply` puts a new state in place (app colors, editors). */
export function useTheme(): {
  state: ThemeState | null;
  error: string | null;
  apply: (next: ThemeState) => void;
  reload: () => void;
} {
  const [state, setState] = useState<ThemeState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => {
    const api = window.strukt;
    if (!api) return;
    api
      .query<ThemeState>('editor.theme')
      .then((s) => {
        setState(s);
        setError(null);
      })
      .catch((e: unknown) => setError(errorOf(e)));
  }, []);
  useEffect(reload, [reload]);
  const apply = useCallback((next: ThemeState) => {
    setState(next);
    applyThemeState(next);
    // Every open editor takes the new theme from its settings, at once.
    void refreshEditorFrames();
  }, []);
  return { state, error, apply, reload };
}

/** After an install: open editors load again to pick the extension up. */
const reloadEditors = () => {
  const pool = useEditorPool.getState();
  if (pool.order.length) pool.reconnectAll();
};

/**
 * Choose a theme: the installed ones (pick one and it applies at once) and theme extensions on
 * Open VSX, each installed only after you confirm.
 */
export function ThemePicker({
  open,
  onOpenChange,
  state,
  onApplied,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  state: ThemeState;
  onApplied: (next: ThemeState) => void;
}) {
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<ThemeExtension | null>(null);
  const [search, setSearch] = useState<{
    query: string;
    results: ThemeExtension[];
    error: string | null;
  } | null>(null);

  // Open VSX, a moment after you stop typing. Empty lists the most installed themes.
  useEffect(() => {
    const api = window.strukt;
    if (!open || !api) return;
    let live = true;
    const wanted = query.trim();
    const timer = setTimeout(
      () => {
        api
          .query<{ results: ThemeExtension[]; error: string | null }>('editor.searchThemes', {
            query: wanted,
          })
          .then((r) => live && setSearch({ query: wanted, ...r }))
          .catch((e: unknown) => live && setSearch({ query: wanted, results: [], error: errorOf(e) }));
      },
      wanted ? 300 : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [open, query]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q
      ? state.themes.filter(
          (t) => t.label.toLowerCase().includes(q) || (t.extension ?? '').toLowerCase().includes(q),
        )
      : state.themes;
  }, [state.themes, query]);

  async function pick(theme: ThemeInfo) {
    if (theme.name === state.name || busy) return;
    setBusy(theme.name);
    setError(null);
    setNote(null);
    try {
      onApplied(await window.strukt!.write<ThemeState>('editor.setTheme', { name: theme.name }));
    } catch (e) {
      setError(errorOf(e));
    } finally {
      setBusy(null);
    }
  }

  async function install(ext: ThemeExtension) {
    setBusy(ext.id);
    setError(null);
    setNote(null);
    try {
      const done = await window.strukt!.write<{
        themes: ThemeInfo[];
        applied: string | null;
        state: ThemeState;
      }>('editor.installTheme', { id: ext.id });
      setConfirming(null);
      onApplied(done.state);
      reloadEditors();
      setSearch(
        (s) =>
          s && { ...s, results: s.results.map((r) => (r.id === ext.id ? { ...r, installed: true } : r)) },
      );
      const applied = done.state.themes.find((t) => t.name === done.applied);
      setNote(
        applied
          ? `Installed. Using ${applied.label}.`
          : `Installed. ${ext.name} has ${done.themes.length} themes. Pick one above.`,
      );
    } catch (e) {
      setError(errorOf(e));
    } finally {
      setBusy(null);
    }
  }

  const results = search?.results ?? [];
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Choose a theme"
      description="The app and every space’s editor use it."
      width={560}
      footer={
        <Button variant="primary" onClick={() => onOpenChange(false)}>
          Done
        </Button>
      }
    >
      <div className={styles.picker}>
        <Input
          type="search"
          placeholder="Search themes"
          aria-label="Search themes"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          autoFocus
        />
        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : null}
        {note ? (
          <p className={styles.note} role="status">
            {note}
          </p>
        ) : null}

        <Label>Installed</Label>
        {shown.length ? (
          <ul className={styles.list} aria-label="Installed themes">
            {shown.map((t) => {
              const current = t.name === state.name;
              return (
                <li key={`${t.extension ?? ''}:${t.name}`}>
                  <button
                    type="button"
                    className={clsx(styles.row, current && styles.current)}
                    aria-current={current || undefined}
                    disabled={!!busy && busy !== t.name}
                    onClick={() => void pick(t)}
                  >
                    <Swatch swatch={t.swatch} />
                    <span className={styles.text}>
                      <b>{t.label}</b>
                      <small>
                        <Meta>
                          {kindText(t)}
                          {t.extension ?? 'Built in'}
                        </Meta>
                      </small>
                    </span>
                    {busy === t.name ? (
                      <Spinner />
                    ) : current ? (
                      <Check size={15} className={styles.check} aria-label="In use" />
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className={styles.empty}>No installed theme matches. Open VSX may have one below.</p>
        )}

        <Label>{query.trim() ? 'On Open VSX' : 'Most installed on Open VSX'}</Label>
        {!search ? (
          <p className={styles.empty}>
            <Spinner /> Searching Open VSX…
          </p>
        ) : search.error ? (
          <p className={styles.error}>{search.error}</p>
        ) : results.length ? (
          <ul className={styles.list} aria-label="Themes on Open VSX">
            {results.map((r) => (
              <li key={r.id} className={styles.ext}>
                <span className={styles.text}>
                  <b>{r.name}</b>
                  <small>
                    <Meta>
                      {r.publisher}
                      {installs(r.downloads)}
                      {r.description || null}
                    </Meta>
                  </small>
                </span>
                {r.installed ? (
                  <span className={styles.state}>Installed</span>
                ) : (
                  <Button size="sm" disabled={!!busy} onClick={() => setConfirming(r)}>
                    Install…
                  </Button>
                )}
                {confirming?.id === r.id ? (
                  <div className={styles.confirm} role="group" aria-label={`Install ${r.name}`}>
                    <span>
                      Install {r.name} from Open VSX? It goes into every space’s editor and its theme is used.
                    </span>
                    <Button size="sm" disabled={busy === r.id} onClick={() => setConfirming(null)}>
                      Cancel
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      loading={busy === r.id}
                      onClick={() => void install(r)}
                    >
                      Install
                    </Button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className={styles.empty}>
            No themes on Open VSX match {search.query ? `“${search.query}”` : 'yet'}.
          </p>
        )}
      </div>
    </Dialog>
  );
}
