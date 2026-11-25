import { Button, Card, Label } from '@strukt/ui-kit';
import { FolderOpen, FolderPlus } from 'lucide-react';
import { useState } from 'react';
import r from '../settings/Settings.module.css';
import s from './Setup.module.css';

const tilde = (path: string) => path.replace(/^\/Users\/[^/]+/, '~');
const errorText = (e: unknown) =>
  e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e);

/**
 * "Also look for projects in": the folders besides the default one where Strukt finds repos,
 * with Add folder… (the folder picker) and Remove. Nothing in a folder changes either way.
 */
export function OtherProjectFolders({
  folders,
  onChanged,
  className,
}: {
  folders: readonly string[];
  /** After a folder was added or removed: read the folders (and their repos) again. */
  onChanged: () => void;
  className?: string;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function add() {
    setError(null);
    setBusy('add');
    try {
      if (await window.strukt?.addProjectFolder()) onChanged();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  async function remove(folder: string) {
    setError(null);
    setBusy(folder);
    try {
      await window.strukt?.write('setup.removeProjectFolder', { folder });
      onChanged();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <Label className={className}>Also look for projects in</Label>
      {folders.length ? (
        <Card className={r.reqs}>
          {folders.map((folder) => (
            <div key={folder} className={s.row}>
              <FolderOpen size={14} aria-hidden="true" />
              <code className={s.path}>{tilde(folder)}</code>
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Remove ${tilde(folder)}`}
                loading={busy === folder}
                onClick={() => void remove(folder)}
              >
                Remove
              </Button>
            </div>
          ))}
        </Card>
      ) : (
        <p className={s.mut}>Only the default folder. Add another to find the repos you keep there.</p>
      )}
      <div className={s.actions}>
        <Button size="sm" icon={<FolderPlus size={14} />} loading={busy === 'add'} onClick={() => void add()}>
          Add folder…
        </Button>
      </div>
      {error ? <p className={s.err}>{error}</p> : null}
    </>
  );
}
