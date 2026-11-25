import type { ManualUpdateReason, UpdateStatus } from '@strukt/shared/browser';
import { Button } from '@strukt/ui-kit';
import { Download, ExternalLink, RefreshCw, Sparkles } from 'lucide-react';
import { useUi } from '../store';
import { useEffect, useState } from 'react';
import c from './Catalog.module.css';
import { Row } from './CatalogForm';

const errorText = (e: unknown) => (e instanceof Error ? e.message.replace(/^.*?Error: /, '') : String(e));
const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** Why this copy can't install the update itself (ADR 0025), in plain words. */
function manualWhy(reason: ManualUpdateReason, current: string, detail?: string): string {
  switch (reason) {
    case 'disk-image':
      return 'Strukt runs from the disk image. Move it to Applications first.';
    case 'translocated':
      return 'macOS runs this copy from a temporary folder. Move Strukt to Applications and open it from there.';
    case 'read-only':
      return "Strukt can't write to the folder it is in.";
    case 'no-checksum':
      return 'The update site gave no checksum to check it with.';
    case 'check-failed':
      return `The download failed a check.${detail ? ` ${detail}` : ''}`;
    case 'install-failed':
      return `It couldn't replace this copy, so Strukt ${current} keeps running.`;
  }
}

/** What the Updates row says, from your side (D19.2). */
export function updatesHint(u: UpdateStatus): string {
  const v = `Strukt ${u.current}`;
  if (u.state === 'off')
    switch (u.reason) {
      case 'test-build':
        return `Updates: off. ${v} can't update itself. Install a newer build by hand.`;
      case 'development':
        return 'Updates: off when Strukt runs from the sources.';
      case 'preview':
        return 'Updates: off in a dev preview.';
      case 'no-feed':
        return `Updates: off. ${v} was built without a releases feed.`;
      case 'turned-off':
        return 'Updates: off (STRUKT_UPDATES=off).';
      case 'translocated':
        return 'Updates: off until Strukt is in your Applications folder and opened from there.';
      case 'demo':
        return 'Updates: off in demo mode.';
    }
  switch (u.state) {
    case 'idle':
      return `${v}. Strukt looks for updates on its own every few hours.`;
    case 'checking':
      return 'Looking for an update…';
    case 'up-to-date':
      return `${v} is up to date${u.checkedAt ? ` (checked at ${time(u.checkedAt)})` : ''}.`;
    case 'downloading':
      return 'Downloading an update…';
    case 'ready':
      return `${u.next ? `Strukt ${u.next}` : 'An update'} is ready. It installs when Strukt restarts.`;
    case 'manual':
      return `${u.next ? `Strukt ${u.next}` : 'A newer version'} is out. ${manualWhy(
        u.manual?.reason ?? 'check-failed',
        u.current,
        u.manual?.detail,
      )} Download it to update by hand.`;
    case 'error':
      return `Couldn't look for updates: ${u.error ?? 'the feed did not answer'}.`;
  }
}

/** Settings › Advanced › Updates: off in test builds, or check now and restart to update. */
export function UpdatesRow() {
  const [u, setU] = useState<UpdateStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const read = () =>
      void window.strukt
        ?.updates()
        .then((s) => live && setU(s ?? null))
        .catch(() => {});
    read();
    // While it checks or downloads, follow along.
    const timer = setInterval(read, 2000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);
  if (!window.strukt || !u) return null;

  async function check() {
    setError(null);
    try {
      setU(await window.strukt!.checkForUpdates());
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function download() {
    setError(null);
    try {
      await window.strukt!.downloadUpdate();
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function install() {
    setError(null);
    try {
      await window.strukt!.installUpdate(true);
    } catch (e) {
      setError(errorText(e));
    }
  }

  const showWhatsNew = async () => {
    setError(null);
    try {
      const w = await window.strukt!.whatsNew();
      useUi.getState().openDialog({ kind: 'whatsNew', version: w.version, notes: w.notes });
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <>
      <Row label="Updates" hint={updatesHint(u)}>
        <div className={c.actions}>
          <Button size="sm" variant="ghost" icon={<Sparkles size={14} />} onClick={() => void showWhatsNew()}>
            What&apos;s new
          </Button>
          {u.state === 'off' ? null : u.state === 'ready' ? (
            <Button size="sm" variant="primary" icon={<Download size={14} />} onClick={() => void install()}>
              Restart to update
            </Button>
          ) : u.state === 'manual' ? (
            <Button
              size="sm"
              variant="primary"
              icon={<ExternalLink size={14} />}
              onClick={() => void download()}
            >
              Download the update
            </Button>
          ) : (
            <Button
              size="sm"
              icon={<RefreshCw size={14} />}
              loading={u.state === 'checking' || u.state === 'downloading'}
              onClick={() => void check()}
            >
              Check now
            </Button>
          )}
        </div>
      </Row>
      {u.state === 'ready' && u.unsigned ? (
        <p className={c.note}>
          Test build: Strukt checked this update against the checksum on its update site. Signed builds also
          get Apple&apos;s check.
        </p>
      ) : null}
      {error ? <p className={c.err}>{error}</p> : null}
    </>
  );
}
