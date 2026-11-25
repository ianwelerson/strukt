import { Button, Card, Dialog, Spinner } from '@strukt/ui-kit';
import clsx from 'clsx';
import { Check, Download } from 'lucide-react';
import { useEffect, useState } from 'react';
import { cleanMessage, useEditorPool } from '../editor/pool';
import { useUi } from '../store';
import styles from './Settings.module.css';

/** What the engine says an import from VS Code would bring over (`editor.importPreview`). */
export interface ImportPreview {
  source: { userDir: string; extensionsDir: string };
  found: boolean;
  settings: { count: number; skipped: { key: string; reason: 'secret' | 'managed' }[] };
  keybindings: { count: number };
  snippets: { files: string[] };
  extensions: {
    id: string;
    name: string;
    version: string | null;
    onOpenVsx: boolean | null;
    installed: boolean;
    /** Runs its own AI chat: not imported, agents run in the AI tab. */
    agent?: boolean;
  }[];
  theme: string | null;
  /** You chose Strukt's theme, so the import leaves it as it is. */
  themeKept?: string | null;
  unreadable: string[];
  last: ImportRecord | null;
}

export interface ImportRecord {
  at: number;
  settings: number;
  keybindings: number;
  snippets: number;
  extensions: { total: number; onOpenVsx: number; installed: number };
}

export interface ImportResult {
  settings: number;
  keybindings: number;
  snippets: number;
  installed: string[];
  failed: { id: string; reason: string }[];
  /** Extensions installing in the background now. */
  queued?: string[];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** `/Users/me/Library/…` → `~/Library/…`, as the mock writes paths. */
const tilde = (path: string) => path.replace(/^\/Users\/[^/]+/, '~');

/** One line for Settings › Editor: what the last import brought over. */
export function lastImportText(last: ImportRecord | null): string {
  if (!last) return 'Bring your settings, keybindings, snippets and extensions over from VS Code.';
  const { total, onOpenVsx } = last.extensions;
  const parts = [
    last.settings ? 'Settings' : null,
    last.keybindings ? 'keybindings' : null,
    last.snippets ? 'snippets' : null,
    total ? plural(total, 'extension') : null,
  ].filter(Boolean) as string[];
  const what = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : (parts[0] ?? '');
  const head = what ? `${what.charAt(0).toUpperCase()}${what.slice(1)}.` : 'Nothing to bring over.';
  return total ? `${head} ${onOpenVsx} of ${total} found on Open VSX.` : head;
}

/** Reads the preview from the engine. */
export function useImportPreview(): { preview: ImportPreview | null; error: string | null } {
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const connected = typeof window !== 'undefined' && !!window.strukt;
  useEffect(() => {
    const api = window.strukt;
    if (!api) return;
    let live = true;
    api
      .query<ImportPreview>('editor.importPreview')
      .then((p) => live && setPreview(p))
      .catch((e: unknown) => live && setError(cleanMessage(e instanceof Error ? e.message : String(e))));
    return () => {
      live = false;
    };
  }, []);
  return {
    preview,
    error: connected ? error : 'Importing from VS Code needs the Strukt app connected to its engine.',
  };
}

function Row({
  tone,
  title,
  detail,
  children,
}: {
  tone: 'ok' | 'warn' | 'off';
  title: string;
  detail: string;
  children?: React.ReactNode;
}) {
  return (
    <div className={styles.req}>
      {/* A checkbox takes the mark's place, on the left like the extensions' list. */}
      {children ?? (
        <span className={clsx(styles.rq, styles[tone])} aria-hidden="true">
          {tone === 'warn' ? '!' : tone === 'ok' ? <Check size={13} /> : '–'}
        </span>
      )}
      <span className={styles.rqt}>
        <b>{title}</b>
        <small>{detail}</small>
      </span>
    </div>
  );
}

/**
 * Import from VS Code: shows what will come over (and which extensions Open VSX has) before
 * anything changes, then applies it for every space's editor. Returns the step's content and
 * its action button, so a dialog (Settings › Editor) or a wizard (onboarding's Editor step)
 * can place them.
 */
export function useEditorImport(onDone?: (result: ImportResult) => void): {
  content: React.ReactNode;
  action: React.ReactNode;
  done: boolean;
  /** How many things are checked to come over (settings, keybindings, snippets, extensions). */
  selected: number;
  /** Imports what is checked; true when it went through. Setup runs it on Continue. */
  run: () => Promise<boolean>;
} {
  const { preview, error: loadError } = useImportPreview();
  const [skip, setSkip] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);

  const found = preview?.extensions.filter((e) => e.onOpenVsx === true && !e.agent) ?? [];
  const missing = preview?.extensions.filter((e) => e.onOpenVsx === false) ?? [];
  const unknown = preview?.extensions.filter((e) => e.onOpenVsx === null) ?? [];
  // Brought over before: what is already here starts unchecked, so importing again only does
  // what you check.
  const before = !!preview?.last;
  const wantsByDefault = (key: string) => {
    if (key.startsWith('ext:')) return !preview?.extensions.find((e) => `ext:${e.id}` === key)?.installed;
    return !before;
  };
  const wants = (key: string) => (key in skip ? !skip[key] : wantsByDefault(key));
  const toInstall = found.filter((e) => wants(`ext:${e.id}`));
  const secrets = preview?.settings.skipped.filter((s) => s.reason === 'secret') ?? [];
  const nothing =
    !!preview &&
    !preview.settings.count &&
    !preview.keybindings.count &&
    !preview.snippets.files.length &&
    !found.length;

  const selected = !preview?.found
    ? 0
    : (preview.settings.count && wants('settings') ? 1 : 0) +
      (preview.keybindings.count && wants('keybindings') ? 1 : 0) +
      (preview.snippets.files.length && wants('snippets') ? 1 : 0) +
      toInstall.length;

  async function run(): Promise<boolean> {
    if (!preview || !window.strukt) return false;
    setBusy(true);
    setError(null);

    try {
      const done = await window.strukt.write<ImportResult>('editor.import', {
        settings: wants('settings'),
        keybindings: wants('keybindings'),
        snippets: wants('snippets'),
        extensions: toInstall.map((e) => e.id),
      });
      setResult(done);
      // Open editors start again with the new settings and extensions.
      if (useEditorPool.getState().order.length) useEditorPool.getState().reconnectAll();
      onDone?.(done);
      return true;
    } catch (e) {
      setError(cleanMessage(e instanceof Error ? e.message : String(e)));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const toggle = (key: string) => (
    <input
      type="checkbox"
      className={styles.check}
      checked={wants(key)}
      disabled={busy || !!result}
      onChange={(e) => setSkip((s) => ({ ...s, [key]: !e.target.checked }))}
      aria-label={`Import ${key.replace(/^ext:/, '')}`}
    />
  );

  let body: React.ReactNode;
  if (loadError) body = <p className={styles.error}>{loadError}</p>;
  else if (!preview)
    body = (
      <p className={styles.loading}>
        <Spinner /> Reading VS Code’s settings and checking Open VSX…
      </p>
    );
  else if (!preview.found)
    body = (
      <p className={styles.desc}>
        VS Code isn’t set up on this Mac: there is nothing in <code>{tilde(preview.source.userDir)}</code>.
      </p>
    );
  else if (result)
    body = (
      <Card className={styles.reqs}>
        <Row
          tone="ok"
          title="Settings and keybindings"
          detail={`${plural(result.settings, 'setting')}, ${plural(result.keybindings, 'keybinding')} and ${plural(result.snippets, 'snippet file')}. Every space’s editor uses them.`}
        />
        {result.queued?.length ? (
          <Row
            tone="ok"
            title={`${plural(result.queued.length, 'extension')} installing`}
            detail="In the background, from Open VSX. The status bar shows how far. Editors pick them up when they finish."
          />
        ) : (
          <Row
            tone={result.failed.length ? 'warn' : 'ok'}
            title={`${plural(result.installed.length, 'extension')} installed`}
            detail={
              result.failed.length
                ? `Not installed: ${result.failed.map((f) => `${f.id} (${f.reason.replace(/\.$/, '')})`).join(', ')}.`
                : 'From Open VSX.'
            }
          />
        )}
      </Card>
    );
  else
    body = (
      <>
        <p className={styles.desc}>
          From <code>{tilde(preview.source.userDir)}</code>.{' '}
          {preview.last
            ? `Brought over ${new Date(preview.last.at).toLocaleDateString([], { month: 'short', day: 'numeric' })}. Check anything to bring it over again.`
            : 'Check what to bring over. Nothing changes until you import.'}
        </p>

        <Card className={styles.reqs}>
          <Row
            tone={preview.settings.count ? 'ok' : 'off'}
            title={`${plural(preview.settings.count, 'setting')}`}
            detail={
              secrets.length
                ? `Left out because they look like secrets: ${secrets.map((s) => s.key).join(', ')}.`
                : preview.themeKept
                  ? `Your theme stays ${preview.themeKept}, as you chose it.`
                  : preview.theme
                    ? `Theme ${preview.theme}. The app and every editor use it.`
                    : 'Fonts, formatting, file and editor settings.'
            }
          >
            {preview.settings.count ? toggle('settings') : null}
          </Row>
          <Row
            tone={preview.keybindings.count ? 'ok' : 'off'}
            title={plural(preview.keybindings.count, 'keybinding')}
            detail="Added to the editor’s own. Strukt’s shortcuts use ⌃⌘, so they don’t clash."
          >
            {preview.keybindings.count ? toggle('keybindings') : null}
          </Row>
          <Row
            tone={preview.snippets.files.length ? 'ok' : 'off'}
            title={plural(preview.snippets.files.length, 'snippet file')}
            detail={preview.snippets.files.join(', ') || 'No user snippets.'}
          >
            {preview.snippets.files.length ? toggle('snippets') : null}
          </Row>
          <Row
            tone={missing.length || unknown.length ? 'warn' : found.length ? 'ok' : 'off'}
            title={plural(preview.extensions.length, 'extension')}
            detail={
              unknown.length === preview.extensions.length && unknown.length
                ? 'Open VSX could not be reached. Try again when you are online.'
                : `${found.length} of ${preview.extensions.length} found on Open VSX.`
            }
          />
        </Card>
        {preview.extensions.length ? (
          <ul className={styles.exts} aria-label="Extensions">
            {preview.extensions.map((e) => (
              <li key={e.id} className={styles.ext}>
                {e.onOpenVsx && !e.agent ? toggle(`ext:${e.id}`) : <span className={styles.checkGap} />}
                <span className={styles.extName}>
                  <b>{e.name}</b>
                  {e.name !== e.id ? <small>{e.id}</small> : null}
                </span>
                <span className={clsx(styles.extState, e.onOpenVsx === false && styles.extMissing)}>
                  {e.agent
                    ? 'Has its own AI chat. Use the AI tab'
                    : e.installed
                      ? 'Installed'
                      : e.onOpenVsx
                        ? 'On Open VSX'
                        : e.onOpenVsx === false
                          ? 'Not on Open VSX'
                          : 'Not checked'}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        {preview.unreadable.length ? (
          <p className={styles.warn}>
            Couldn’t read {preview.unreadable.join(', ')}: they aren’t valid JSON.
          </p>
        ) : null}
        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : null}
      </>
    );

  const label = toInstall.length ? `Import and install ${plural(toInstall.length, 'extension')}` : 'Import';
  return {
    content: <div className={styles.step}>{body}</div>,
    action: result ? null : (
      <Button
        variant="primary"
        icon={<Download size={14} />}
        disabled={!preview?.found || nothing || busy}
        loading={busy}
        onClick={() => void run()}
      >
        {busy && toInstall.length ? `Installing ${plural(toInstall.length, 'extension')}…` : label}
      </Button>
    ),
    done: !!result,
    selected,
    run,
  };
}

/** The dialog Settings › Editor opens. */
export function ImportVsCode() {
  const open = useUi((s) => s.dialog?.kind === 'importVsCode');
  return open ? <ImportVsCodeDialog /> : null;
}

function ImportVsCodeDialog() {
  const close = () => useUi.getState().openDialog(null);
  const step = useEditorImport();
  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : close())}
      title="Import from VS Code"
      description="Settings, keybindings and snippets for every space’s editor, and your extensions from Open VSX."
      width={620}
      footer={
        <>
          <span style={{ flex: 1 }} />
          <Button onClick={close}>{step.done ? 'Done' : 'Cancel'}</Button>
          {step.action}
        </>
      }
    >
      {step.content}
    </Dialog>
  );
}
