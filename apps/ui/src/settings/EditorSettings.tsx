import { Button, Label } from '@strukt/ui-kit';
import { useEffect, useState } from 'react';
import { useUi } from '../store';
import v from '../views/Views.module.css';
import { lastImportText, type ImportRecord } from './EditorImport';
import styles from './Settings.module.css';

/** Settings › Editor, below its title: import from VS Code and the extension gallery. */
export function EditorSettings() {
  const dialogOpen = useUi((s) => s.dialog?.kind === 'importVsCode');
  // Without the engine there is no import to read.
  const [last, setLast] = useState<ImportRecord | null | undefined>(window.strukt ? undefined : null);

  // Read again when the import dialog closes, so the line says what the import brought.
  useEffect(() => {
    const api = window.strukt;
    if (!api || dialogOpen) return;
    let live = true;
    api
      .query<{ last: ImportRecord | null }>('editor.importPreview')
      .then((p) => live && setLast(p.last))
      .catch(() => live && setLast(null));
    return () => {
      live = false;
    };
  }, [dialogOpen]);

  return (
    <>
      <p className={v.desc}>Strukt uses VS Code’s editor. Bring your setup over.</p>
      <div className={v.fgroup}>
        <Label>Editor</Label>
        <div className={v.frow}>
          <div className={v.fl}>
            <b>Import from VS Code</b>
            <small>{last === undefined ? 'Reading the last import…' : lastImportText(last)}</small>
          </div>
          <Button
            size="sm"
            disabled={!window.strukt}
            onClick={() => useUi.getState().openDialog({ kind: 'importVsCode' })}
          >
            {last ? 'Import again' : 'Import…'}
          </Button>
        </div>
        <div className={v.frow}>
          <div className={v.fl}>
            <b>Extension gallery</b>
            <small>Extensions install from Open VSX only.</small>
          </div>
          <span className={styles.value}>Open VSX</span>
        </div>
      </div>
    </>
  );
}
