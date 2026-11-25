import { Button, Dialog, Label } from '@strukt/ui-kit';
import { Download, RefreshCw, RotateCcw, Upload } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useWorkspace } from '../data/workspace';
import { useUi } from '../store';
import v from '../views/Views.module.css';
import c from './Catalog.module.css';
import { CatalogSection, Row } from './CatalogForm';
import { CliLinkRow } from './CliLink';
import { DiagnosticsRows } from './Diagnostics';
import { UpdatesRow } from './Updates';

interface Health {
  version: string;
  uptimeMs: number;
  pid: number;
  activeWork: boolean;
}
interface ImportChange {
  area: 'setting' | 'workflow' | 'editor' | 'mcp' | 'project' | 'dashboard';
  where: string;
  key: string;
  current: unknown;
  incoming: unknown;
  merge?: boolean;
  skipped?: string;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message.replace(/^.*?Error: /, '') : String(e));
const shown = (x: unknown) =>
  x === null || x === undefined ? 'not set' : typeof x === 'string' ? x : JSON.stringify(x);
const AREA: Record<ImportChange['area'], string> = {
  setting: 'Setting',
  workflow: 'Workflow',
  editor: 'Editor',
  mcp: 'MCP server',
  project: 'Project',
  dashboard: 'App dashboard',
};
const uptime = (ms: number) => {
  const m = Math.floor(ms / 60_000);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
};

/** Settings › Advanced: the engine, moving to another Mac, dev preview mode and reset. */
export function AdvancedSettings() {
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ text: string; changes: ImportChange[] } | null>(null);
  const [resetting, setResetting] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [restart, setRestart] = useState<'asking' | 'running' | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const go = useUi((s) => s.go);
  const reload = useWorkspace((s) => s.load);
  const readHealth = useCallback(
    () =>
      window.strukt
        ?.query<Health>('health')
        .then((h) => (setHealth(h), h))
        .catch(() => (setHealth(null), null)) ?? Promise.resolve(null),
    [],
  );
  useEffect(() => {
    void readHealth();
  }, [readHealth]);
  if (!window.strukt) return <p className={v.desc}>Open Strukt connected to its engine to change these.</p>;

  async function exportFile() {
    setError(null);
    try {
      const bundle = await window.strukt!.query('settings.export');
      const blob = new Blob([`${JSON.stringify(bundle, null, 2)}\n`], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'strukt-settings.json';
      a.click();
      URL.revokeObjectURL(a.href);
      setDone('Exported. Keys and tokens aren’t in the file. Connect them again on the other Mac.');
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function pickFile(f: File | undefined) {
    if (!f) return;
    setError(null);
    try {
      const text = await f.text();
      const { changes } = await window.strukt!.query<{ changes: ImportChange[] }>('settings.importPreview', {
        text,
      });
      setPreview({ text, changes });
    } catch (e) {
      setError(errorText(e));
    } finally {
      if (file.current) file.current.value = '';
    }
  }

  async function applyImport() {
    if (!preview) return;
    setBusy(true);
    try {
      const r = await window.strukt!.write<{ applied: number; skipped: number }>('settings.import', {
        text: preview.text,
      });
      setPreview(null);
      setDone(
        `Imported ${r.applied} change${r.applied === 1 ? '' : 's'}${r.skipped ? `, ${r.skipped} left as they are` : ''}.`,
      );
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  /** Restarts at once when nothing runs; with work running it asks first, like quitting. */
  async function askRestart() {
    setError(null);
    const h = await readHealth();
    if (h?.activeWork) setRestart('asking');
    else await restartNow();
  }

  async function restartNow() {
    setRestart('running');
    try {
      const status = await window.strukt!.restartEngine(true);
      if (status !== 'connected')
        setError("The engine didn't start again. Its log is in the data folder's logs.");
      else setDone('The engine restarted.');
      await readHealth();
      await reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setRestart(null);
    }
  }

  async function reset() {
    setBusy(true);
    try {
      const r = await window.strukt!.write<{ removed: number }>('settings.reset', { confirm: true });
      setResetting(false);
      setDone(`${r.removed} setting${r.removed === 1 ? '' : 's'} back to the default.`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className={v.fgroup}>
        <Label>Engine</Label>
        <Row
          label="Daemon"
          hint={health ? `Running v${health.version}, up ${uptime(health.uptimeMs)}` : 'Not reachable'}
        >
          <span className={c.rowActions}>
            <Button size="sm" onClick={() => go({ view: 'activity' })}>
              Show logs
            </Button>
            <Button
              size="sm"
              icon={<RefreshCw size={14} />}
              loading={restart === 'running'}
              onClick={() => void askRestart()}
            >
              Restart the engine
            </Button>
          </span>
        </Row>
        <CliLinkRow />
        <UpdatesRow />
      </div>
      <div className={v.fgroup}>
        <Label>Move to another Mac</Label>
        <Row
          label="Export settings"
          hint="Settings, project overrides, workflows, editor settings and MCP servers, without any key or token."
        >
          <Button size="sm" icon={<Download size={14} />} onClick={() => void exportFile()}>
            Export
          </Button>
        </Row>
        <Row
          label="Import settings"
          hint="Shows each difference before applying. Lists are merged, not replaced."
        >
          <Button size="sm" icon={<Upload size={14} />} onClick={() => file.current?.click()}>
            Import…
          </Button>
          <input
            ref={file}
            type="file"
            accept="application/json,.json"
            hidden
            aria-label="Settings file"
            onChange={(e) => void pickFile(e.target.files?.[0])}
          />
        </Row>
      </div>
      <CatalogSection section="advanced" />
      <DiagnosticsRows />
      <div className={v.fgroup}>
        <Label>Reset</Label>
        <Row
          label="Reset settings"
          hint="Every app setting goes back to its default. Projects, spaces and keys are kept."
        >
          <Button
            size="sm"
            variant="danger"
            icon={<RotateCcw size={14} />}
            onClick={() => setResetting(true)}
          >
            Reset…
          </Button>
        </Row>
      </div>
      {done ? <p className={v.mut}>{done}</p> : null}
      {error ? <p className={c.err}>{error}</p> : null}

      <Dialog
        open={!!preview}
        onOpenChange={(o) => (o ? undefined : setPreview(null))}
        title="Import settings"
        description={
          preview?.changes.length
            ? `${preview.changes.length} difference${preview.changes.length === 1 ? '' : 's'} from this Mac. Nothing changes until you import.`
            : 'This file matches this Mac. Nothing to change.'
        }
        width={640}
        footer={
          <>
            <span style={{ flex: 1 }} />
            <Button onClick={() => setPreview(null)}>Cancel</Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={!preview?.changes.some((x) => !x.skipped)}
              onClick={() => void applyImport()}
            >
              Import {preview?.changes.filter((x) => !x.skipped).length ?? 0} changes
            </Button>
          </>
        }
      >
        <ul className={c.changes} aria-label="Differences">
          {(preview?.changes ?? []).map((x, i) => (
            <li key={i}>
              <span>{AREA[x.area]}</span>
              <span>
                <b>
                  {x.where} › {x.key}
                </b>
                <small>
                  {x.skipped
                    ? x.skipped
                    : `${shown(x.current)} → ${shown(x.incoming)}${x.merge ? ' (lists merged)' : ''}`}
                </small>
              </span>
            </li>
          ))}
        </ul>
      </Dialog>
      <Dialog
        open={restart === 'asking'}
        onOpenChange={(o) => (o ? undefined : setRestart(null))}
        title="Work is still running"
        description="Restarting stops running turns and pauses working spaces. Queued work waits until the engine is back."
        footer={
          <>
            <span style={{ flex: 1 }} />
            <Button onClick={() => setRestart(null)}>Cancel</Button>
            <Button variant="danger" onClick={() => void restartNow()}>
              Restart the engine
            </Button>
          </>
        }
      >
        {null}
      </Dialog>
      <Dialog
        open={resetting}
        onOpenChange={setResetting}
        title="Reset settings?"
        description="Every app setting goes back to its default. Project overrides, projects, spaces and keys in your Keychain stay."
        footer={
          <>
            <span style={{ flex: 1 }} />
            <Button onClick={() => setResetting(false)}>Cancel</Button>
            <Button variant="danger" loading={busy} onClick={() => void reset()}>
              Reset settings
            </Button>
          </>
        }
      >
        {null}
      </Dialog>
    </>
  );
}
