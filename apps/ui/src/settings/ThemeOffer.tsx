import { Button } from '@strukt/ui-kit';
import { useState } from 'react';
import { cleanMessage, useEditorPool } from '../editor/pool';
import v from '../views/Views.module.css';
import styles from './ThemePicker.module.css';
import type { ThemeState } from './ThemePicker';

const errorOf = (e: unknown) =>
  cleanMessage(e instanceof Error ? e.message : String(e)).replace(/^.*?Error: /, '');

/**
 * Your VS Code theme, offered while Strukt's default is in use (Settings › Appearance and
 * setup's Editor step). Using it may install its extension from Open VSX, after you confirm.
 * VS Code itself is only read.
 */
export function ThemeOffer({
  state,
  onApplied,
}: {
  state: ThemeState;
  onApplied: (next: ThemeState) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const offer = state.offer;
  if (!offer || !window.strukt) return null;
  const canInstall = !offer.installed && !!offer.extension;

  async function run(write: () => Promise<ThemeState>) {
    setBusy(true);
    setError(null);
    try {
      onApplied(await write());
    } catch (e) {
      setError(errorOf(e));
    } finally {
      setBusy(false);
    }
  }

  const use = () =>
    run(async () => {
      const api = window.strukt!;
      if (offer.installed)
        return api.write<ThemeState>('editor.setTheme', { name: offer.name, from: 'vscode' });
      const done = await api.write<{ state: ThemeState }>('editor.installTheme', {
        id: offer.extension!,
        use: offer.name,
        from: 'vscode',
      });
      // Open editors load again to pick the new extension up.
      const pool = useEditorPool.getState();
      if (pool.order.length) pool.reconnectAll();
      return done.state;
    });
  const keep = () => run(() => window.strukt!.write<ThemeState>('editor.dismissThemeOffer', {}));

  const hint = offer.installed
    ? 'VS Code uses it. Nothing in VS Code changes.'
    : canInstall
      ? `VS Code uses it. It installs ${offer.extension} from Open VSX. Nothing in VS Code changes.`
      : 'VS Code uses it, but Strukt can’t tell which extension brings it. Search for it in Change….';

  return (
    <div className={v.frow} role="group" aria-label="Your VS Code theme">
      <div className={v.fl}>
        <b>Use {offer.name}?</b>
        <small className={error ? styles.error : undefined}>{error ?? hint}</small>
      </div>
      <span className={styles.currentTheme}>
        {confirming ? (
          <>
            <Button size="sm" disabled={busy} onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button size="sm" variant="primary" loading={busy} onClick={() => void use()}>
              Install and use
            </Button>
          </>
        ) : (
          <>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void keep()}>
              Keep Strukt’s
            </Button>
            {offer.installed || canInstall ? (
              <Button
                size="sm"
                variant="primary"
                loading={busy}
                onClick={() => (offer.installed ? void use() : setConfirming(true))}
              >
                {offer.installed ? 'Use it' : 'Install and use…'}
              </Button>
            ) : null}
          </>
        )}
      </span>
    </div>
  );
}
