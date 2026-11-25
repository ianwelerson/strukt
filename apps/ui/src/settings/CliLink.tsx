import type { CliLinkStatus } from '@strukt/shared/browser';
import { Button, Dialog } from '@strukt/ui-kit';
import { clsx } from 'clsx';
import { Check, Terminal } from 'lucide-react';
import { useEffect, useState } from 'react';
import v from '../views/Views.module.css';
import c from './Catalog.module.css';
import r from './Settings.module.css';
import { Row } from './CatalogForm';

const errorText = (e: unknown) => (e instanceof Error ? e.message.replace(/^.*?Error: /, '') : String(e));

/** What the row says about the link, from your side. */
export function cliLinkHint(link: CliLinkStatus): string {
  switch (link.state) {
    case 'linked':
      return link.onPath
        ? `strukt works in any terminal. The link is ${link.path}.`
        : `Linked at ${link.path}, but ~/.local/bin isn't on your PATH. Add export PATH="$HOME/.local/bin:$PATH" to your shell profile.`;
    case 'missing':
      return `Use strukt from any terminal: Strukt adds a link at ${link.path} to the command inside the app.`;
    case 'elsewhere':
      return `${link.path} points at ${link.target ?? 'another copy'}. Linking points it at this app.`;
    case 'blocked':
      return `${link.path} is a file Strukt didn't make, so it stays. Move it away to link the command.`;
    case 'translocated':
      return 'Move Strukt to Applications and open it from there first.';
    case 'unavailable':
      return 'Only the installed app can link the command. In the repo, run pnpm strukt.';
  }
}

/**
 * The `strukt` command in your terminal (Settings › Advanced and setup's Requirements): links
 * ~/.local/bin/strukt to the launcher in the app, after you confirm. Unlinking removes only that link.
 */
export function CliLinkRow({ layout = 'row' }: { layout?: 'row' | 'check' } = {}) {
  const [link, setLink] = useState<CliLinkStatus | null>(null);
  const [asking, setAsking] = useState<'link' | 'unlink' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void window.strukt
      ?.cliLink()
      .then(setLink)
      .catch(() => {});
  }, []);
  if (!window.strukt || !link) return null;

  async function apply() {
    setBusy(true);
    setError(null);
    try {
      setLink(await window.strukt!.setCliLink(asking === 'link', true));
      setAsking(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const canLink = link.state === 'missing' || link.state === 'elsewhere';
  const action =
    link.state === 'linked' ? (
      <Button size="sm" onClick={() => setAsking('unlink')}>
        Unlink…
      </Button>
    ) : (
      <Button size="sm" icon={<Terminal size={14} />} disabled={!canLink} onClick={() => setAsking('link')}>
        Link…
      </Button>
    );
  // Setup's Command line step: one checked row, like the Requirements step.
  const row =
    layout === 'check' ? (
      <div className={r.req}>
        <span
          className={clsx(r.rq, link.state === 'linked' && link.onPath ? r.ok : r.warn)}
          aria-label={link.state === 'linked' ? 'Linked' : 'Not linked'}
        >
          {link.state === 'linked' && link.onPath ? <Check size={12} /> : '!'}
        </span>
        <span className={r.rqt}>
          <b>
            <code>strukt</code> command
          </b>
          <small>{cliLinkHint(link)}</small>
        </span>
        {action}
      </div>
    ) : null;
  return (
    <>
      {row ?? (
        <Row label="strukt command" hint={cliLinkHint(link)}>
          {link.state === 'linked' ? (
            <Button size="sm" onClick={() => setAsking('unlink')}>
              Unlink…
            </Button>
          ) : (
            <Button
              size="sm"
              icon={<Terminal size={14} />}
              disabled={!canLink}
              onClick={() => setAsking('link')}
            >
              Link…
            </Button>
          )}
        </Row>
      )}
      {error ? <p className={c.err}>{error}</p> : null}
      <Dialog
        open={asking !== null}
        onOpenChange={(o) => (o ? undefined : setAsking(null))}
        title={asking === 'link' ? 'Link the strukt command?' : 'Unlink the strukt command?'}
        description={
          asking === 'link'
            ? `Strukt adds a link at ${link.path} to the command inside the app${
                link.state === 'elsewhere' ? `, replacing the link to ${link.target ?? 'another copy'}` : ''
              }. Nothing else on your Mac changes.`
            : `Strukt removes the link at ${link.path}. The app and your data stay as they are.`
        }
        footer={
          <>
            <span style={{ flex: 1 }} />
            <Button onClick={() => setAsking(null)}>Cancel</Button>
            <Button variant="primary" loading={busy} onClick={() => void apply()}>
              {asking === 'link' ? 'Link strukt' : 'Unlink strukt'}
            </Button>
          </>
        }
      >
        {asking === 'link' && !link.onPath ? (
          <p className={v.mut}>
            ~/.local/bin isn&apos;t on your PATH yet. Add export PATH=&quot;$HOME/.local/bin:$PATH&quot; to
            your shell profile so the terminal finds it.
          </p>
        ) : null}
      </Dialog>
    </>
  );
}
