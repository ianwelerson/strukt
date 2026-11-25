// VS Code, in the sidebar, in Strukt's look: open the workspace in focus in the full workbench,
// the one VS Code server every workspace shares with what it uses, and the workspaces shown in it.
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Code2, Download, ExternalLink, Power, X } from 'lucide-react';
import { Button, IconButton, Panel, PanelRow, Pill, RowText, Tooltip, Vital, Vitals } from '@strukt/ui-kit';
import '@strukt/ui-kit/tokens.css';
import { Head } from '@strukt/orca-shared/Head';
import { orca, syncTheme } from '@strukt/orca-shared/orca';
import '@strukt/orca-shared/frame.css';
import type { EditorState } from './protocol';

const mb = (b: number) =>
  b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)} GB` : `${Math.round(b / 1024 ** 2)} MB`;
const since = (t: number) => {
  const m = Math.round((Date.now() - t) / 60_000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min` : `${Math.round(m / 60)} h`;
};
const scheme = () => (document.documentElement.classList.contains('light') ? 'light' : 'dark');
const home = (p: string) => p.replace(/^\/Users\/[^/]+/, '~');

function EditorPanel() {
  const [s, setS] = useState<EditorState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = async () => {
    try {
      setS(await orca.plugin.request('editor.state'));
    } catch (e) {
      setNote((e as Error).message);
      setTimeout(() => void load(), 2000);
    }
  };
  useEffect(() => {
    syncTheme();
    const subs = [
      orca.on('theme', () => {
        syncTheme();
        void orca.plugin.request('editor.theme', { theme: scheme() }).catch(() => undefined);
      }),
      orca.plugin.on('editor.changed', () => void load()),
      orca.on('workspace.changed', () => void load()),
    ];
    // Orca's real scheme, so VS Code follows an Orca theme that differs from macOS.
    void orca.plugin.request('editor.theme', { theme: scheme() }).catch(() => undefined);
    void load();
    const tick = setInterval(() => void load(), 15_000);
    return () => {
      subs.forEach((x) => x.dispose());
      clearInterval(tick);
    };
  }, []);

  const open = async (workspaceId?: string) => {
    setBusy(workspaceId ?? 'focused');
    setNote(null);
    try {
      const r = await orca.plugin.request(
        'editor.open',
        { ...(workspaceId ? { workspaceId } : {}), theme: scheme() },
        { timeoutMs: 60_000 },
      );
      setNote(r.tab ? null : r.message);
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setBusy(null);
      void load();
    }
  };
  const install = async () => {
    setBusy('install');
    await orca.plugin
      .request('editor.install', undefined, { timeoutMs: 120_000 })
      .catch((e: Error) => setNote(e.message));
    setBusy(null);
    void load();
  };

  if (!s)
    return (
      <div className="sk">
        <Head title="VS Code" />
        <p className="sk-note">{note ?? 'Loading'}</p>
      </div>
    );
  const ready = s.build.status === 'ready';
  const srv = s.server;
  const focusedOpen = s.focused ? s.opened.find((o) => o.workspaceId === s.focused!.workspaceId) : undefined;

  return (
    <div className="sk">
      <Head
        title="VS Code"
        sub={
          ready
            ? srv
              ? `Running, ${srv.connections} window${srv.connections === 1 ? '' : 's'} open`
              : 'Starts when you open a workspace'
            : 'Not installed yet'
        }
      />
      {note ? <p className="sk-err">{note}</p> : null}

      {!ready ? (
        <Panel title="Install VS Code">
          <p className="sk-note">
            {s.build.status === 'failed'
              ? s.build.message
              : `VSCodium ${s.build.version}, about 70 MB from its GitHub release, checked against its SHA-256. Extensions come from Open VSX.`}
          </p>
          <div className="sk-actions" style={{ marginTop: 10 }}>
            <Button
              size="sm"
              variant="primary"
              icon={<Download size={14} />}
              loading={s.build.status === 'installing' || busy === 'install'}
              onClick={() => void install()}
            >
              {s.build.status === 'installing' ? 'Installing' : 'Install'}
            </Button>
          </div>
        </Panel>
      ) : null}

      <Panel title="In focus">
        {s.focused ? (
          <div className="sk-stack tight">
            <RowText title={s.focused.name} meta={home(s.focused.path)} />
            <div className="sk-actions">
              <Tooltip content="The full workbench for this workspace, in an Orca tab" shortcut="⌘⌥E">
                <span>
                  <Button
                    size="sm"
                    variant="primary"
                    icon={<Code2 size={14} />}
                    disabled={!ready}
                    loading={busy === 'focused'}
                    onClick={() => void open()}
                  >
                    {focusedOpen?.tab ? 'Show in VS Code' : 'Open in VS Code'}
                  </Button>
                </span>
              </Tooltip>
              {focusedOpen?.tab ? (
                <Pill tone="green" dot>
                  In a tab
                </Pill>
              ) : null}
            </div>
          </div>
        ) : (
          <p className="sk-note">Open a workspace in Orca, then open it in VS Code here.</p>
        )}
      </Panel>

      {ready ? (
        <Panel
          title="Server"
          right={
            srv ? (
              <Tooltip content="Close every VS Code tab and stop the server. It starts again when you open a workspace">
                <IconButton
                  size="sm"
                  label="Stop the VS Code server"
                  icon={<Power size={13} />}
                  onClick={() => void orca.plugin.request('editor.stop').then(load)}
                />
              </Tooltip>
            ) : null
          }
          foot={
            <span className="sk-note">
              {`One server for every workspace, so VS Code keeps its settings and opens quickly. It stops after ${s.idleMinutes} min with no window open, sooner when memory is tight.`}
            </span>
          }
        >
          {srv ? (
            <Vitals label="VS Code server">
              <Vital
                value={srv.bytes ? mb(srv.bytes) : 'Measuring'}
                label="memory"
                lead={<span className="sk-dot green" />}
              />
              <Vital value={srv.connections} label={srv.connections === 1 ? 'window' : 'windows'} />
              <Vital
                value={srv.connections || !srv.idleSince ? since(srv.startedAt) : since(srv.idleSince)}
                label={srv.connections || !srv.idleSince ? 'up' : 'idle'}
              />
            </Vitals>
          ) : (
            <p className="sk-note">Not running. It starts in a moment when you open a workspace.</p>
          )}
        </Panel>
      ) : null}

      <Panel title="Shown in VS Code" count={s.opened.length || undefined} rows>
        {s.opened.length ? (
          s.opened.map((o) => (
            <PanelRow key={o.workspaceId}>
              <div className="sk-grow">
                <RowText
                  title={o.name}
                  meta={`${home(o.path)}, opened ${since(o.openedAt)}${since(o.openedAt) === 'just now' ? '' : ' ago'}`}
                />
              </div>
              <span className="sk-row-actions show">
                <Tooltip content={o.tab ? 'Bring its tab back' : 'Open it again'}>
                  <IconButton
                    size="sm"
                    label={o.tab ? 'Show its tab' : 'Open it again'}
                    icon={<ExternalLink size={13} />}
                    disabled={!ready || busy === o.workspaceId}
                    onClick={() => void open(o.workspaceId)}
                  />
                </Tooltip>
                <Tooltip content="Close its VS Code tab">
                  <IconButton
                    size="sm"
                    label={`Close VS Code for ${o.name}`}
                    icon={<X size={13} />}
                    onClick={() =>
                      void orca.plugin.request('editor.forget', { workspaceId: o.workspaceId }).then(load)
                    }
                  />
                </Tooltip>
              </span>
            </PanelRow>
          ))
        ) : (
          <PanelRow>
            <span className="sk-note">None yet.</span>
          </PanelRow>
        )}
      </Panel>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<EditorPanel />);
