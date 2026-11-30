// Assigned to you: work from GitHub and Linear, offered to the queue. Nothing joins the queue until
// you add it; a Linear issue asks which project it's for.
import { useCallback, useEffect, useState } from 'react';
import { ExternalLink, Plus, RotateCw } from 'lucide-react';
import { Button, IconButton, Input, Panel, PanelRow, Pill, RowText, Tooltip } from '@strukt/ui-kit';
import { orca } from '@strukt/orca-shared/orca';
import type { TrackerItem, TrackersView } from '../protocol';

/**
 * Items assigned to you that aren't in the queue. `inQueue` is the board's live queue, so an item
 * you remove from the queue comes back here at once, without waiting for the next read.
 */
export function TrackersPanel({ onAdded, inQueue }: { onAdded: () => Promise<void>; inQueue?: string[] }) {
  const [view, setView] = useState<TrackersView | null>(null);
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [key, setKey] = useState('');
  const [pick, setPick] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const [v, ps] = await Promise.all([
        orca.plugin.request('tracker.list', undefined, { timeoutMs: 60_000 }),
        orca.plugin.request('queue.projects'),
      ]);
      setView(v);
      setProjects(ps);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => void load(), [load]);

  const add = async (item: TrackerItem) => {
    const projectId = item.projectId ?? pick[item.key] ?? projects[0]?.id;
    if (!projectId) return setError('Add a project to Orca first.');
    try {
      await orca.plugin.request('tracker.add', { source: item.source, key: item.key, projectId });
      await Promise.all([load(), onAdded()]);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const saveKey = async (value: string | null) => {
    await orca.plugin.request('tracker.setLinearKey', { key: value });
    setKey('');
    setConnecting(false);
    await load();
  };

  const queued = inQueue ?? view?.queued ?? [];
  const open = view ? view.items.filter((i) => !queued.includes(i.key)) : [];
  return (
    <Panel
      title="Assigned to you"
      count={open.length}
      rows
      right={
        <Tooltip content="Read GitHub and Linear again">
          <IconButton
            size="sm"
            label="Refresh"
            icon={<RotateCw size={14} />}
            disabled={busy}
            onClick={() => void load()}
          />
        </Tooltip>
      }
      foot={
        <span className="sk-note">
          {view?.linear === 'connected' ? (
            <>
              Linear is connected.{' '}
              <button className="sk-link" onClick={() => void saveKey(null)}>
                Disconnect
              </button>
            </>
          ) : connecting ? null : (
            <>
              GitHub issues come from the GitHub CLI.{' '}
              <button className="sk-link" onClick={() => setConnecting(true)}>
                Connect Linear
              </button>
            </>
          )}
        </span>
      }
    >
      {connecting ? (
        <div className="sk-form">
          <label className="sk-label">
            Linear API key
            <Input
              type="password"
              autoFocus
              value={key}
              placeholder="lin_api_…"
              onChange={(e) => setKey(e.target.value)}
            />
          </label>
          <span className="sk-note">Kept in Orca’s encrypted plugin storage, never in your repo.</span>
          <span className="sk-row-actions show">
            <Button size="sm" variant="ghost" onClick={() => setConnecting(false)}>
              Cancel
            </Button>
            <Button size="sm" variant="primary" disabled={!key.trim()} onClick={() => void saveKey(key)}>
              Connect
            </Button>
          </span>
        </div>
      ) : null}
      {error ? (
        <PanelRow>
          <span className="sk-err">{error}</span>
        </PanelRow>
      ) : null}
      {view?.problems.map((p) => (
        <PanelRow key={p}>
          <span className="sk-err">{p}</span>
        </PanelRow>
      ))}
      {view?.github === 'no_cli' ? (
        <PanelRow>
          <span className="sk-note">
            Install the GitHub CLI (gh) and sign in to see your GitHub issues here.
          </span>
        </PanelRow>
      ) : null}
      {!view ? (
        <PanelRow>
          <span className="sk-note">Reading your trackers…</span>
        </PanelRow>
      ) : open.length ? (
        open.map((i) => (
          <PanelRow key={`${i.source}:${i.key}`}>
            <div className="sk-grow">
              <RowText title={i.title} meta={i.key} />
              <div className="sk-pills">
                <Pill>{i.source === 'github' ? 'GitHub' : 'Linear'}</Pill>
                {i.labels.slice(0, 3).map((l) => (
                  <Pill key={l} tone="muted">
                    {l}
                  </Pill>
                ))}
              </div>
            </div>
            <span className="sk-queue-actions">
              {i.projectId === null ? (
                <select
                  className="sk-select"
                  aria-label={`Project for ${i.key}`}
                  value={pick[i.key] ?? projects[0]?.id ?? ''}
                  onChange={(e) => setPick({ ...pick, [i.key]: e.target.value })}
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              ) : null}
              <IconButton
                size="sm"
                label={`Open ${i.key}`}
                icon={<ExternalLink size={13} />}
                onClick={() => void orca.shell?.openExternal(i.url)}
              />
              <Button size="sm" icon={<Plus size={13} />} onClick={() => void add(i)}>
                Add to the queue
              </Button>
            </span>
          </PanelRow>
        ))
      ) : (
        <PanelRow>
          <span className="sk-note">Nothing assigned to you that isn’t in the queue already.</span>
        </PanelRow>
      )}
    </Panel>
  );
}
