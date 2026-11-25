import { Button, Label, Select } from '@strukt/ui-kit';
import { FolderOpen } from 'lucide-react';
import { useEffect, useState } from 'react';
import { errorText, tilde } from './jobs';
import styles from './Projects.module.css';

/** Your project folders, the default one first, as setup.state names them. */
export function useProjectFolders(): string[] | undefined {
  const [folders, setFolders] = useState<string[] | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void window.strukt
      ?.query<{ codeFolder: string; projectFolders?: string[] }>('setup.state')
      .then((s) => live && setFolders([...(s.codeFolder ? [s.codeFolder] : []), ...(s.projectFolders ?? [])]))
      .catch(() => live && setFolders([]));
    return () => {
      live = false;
    };
  }, []);
  return folders;
}

/**
 * Where a clone or a new project goes: your default folder unless you pick another. The other
 * project folders are quick picks, and Choose a folder… opens the folder picker.
 */
export function WhereField({
  value,
  onChange,
  folders,
  disabled,
}: {
  /** The folder chosen; empty means the default (the first of `folders`). */
  value: string;
  onChange: (folder: string) => void;
  /** Your project folders, the default one first. */
  folders: readonly string[];
  disabled?: boolean;
}) {
  const [picked, setPicked] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const defaultFolder = folders[0] ?? '';
  const current = value || defaultFolder;
  const all = [...new Set([...folders, ...picked, ...(current ? [current] : [])])];

  async function choose() {
    setError(null);
    try {
      const folder = await window.strukt?.chooseTargetFolder();
      if (!folder) return;
      setPicked((p) => (p.includes(folder) ? p : [...p, folder]));
      onChange(folder === defaultFolder ? '' : folder);
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <>
      <Label>Where</Label>
      <div className={styles.pickRow}>
        {all.length ? (
          <Select
            className={styles.grow}
            label="Where"
            value={current}
            onChange={(f) => onChange(f === defaultFolder ? '' : f)}
            disabled={disabled}
            options={all.map((f) => ({
              value: f,
              label: tilde(f),
              ...(f === defaultFolder ? { description: 'Default folder for new projects' } : {}),
            }))}
          />
        ) : (
          <span className={styles.into}>No default folder yet.</span>
        )}
        <Button icon={<FolderOpen size={14} />} disabled={disabled} onClick={() => void choose()}>
          Choose a folder…
        </Button>
      </div>
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}
