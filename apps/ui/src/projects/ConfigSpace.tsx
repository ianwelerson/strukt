/**
 * The config space (ADR 0044): one space per repo where its `.strukt/` changes collect before
 * they are committed and shipped as a PR. Every "save to the repo" action in the app goes through
 * here: "Add to the config space" when the repo has one open, "Start a config space" when it
 * doesn't. A confirm says which files go where first. Screens that read `.strukt/` re-read when
 * the config space changes (`useConfigChanged`).
 */
import type { BridgeEvent } from '@strukt/shared/browser';
import { Button, Card, Dialog, Label, Meta } from '@strukt/ui-kit';
import { ArrowRight, Check, FolderGit2, Info, TriangleAlert } from 'lucide-react';
import { clsx } from 'clsx';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useUi } from '../store';
import s from './RepoConfig.module.css';

export interface ConfigSpaceStatus {
  projectId: string;
  available: boolean;
  space: {
    id: string;
    title: string;
    branch: string;
    status: string;
    ready: boolean;
    pr: { url: string | null; key: string | null } | null;
  } | null;
  waiting: { path: string; state: 'uncommitted' | 'committed' }[];
  toAdd: string[];
  conflicts: string[];
  candidates: { id: string; title: string; branch: string; files: string[] }[];
}

export interface ConfigSpaceAdded {
  spaceId: string;
  title: string;
  branch: string;
  started: boolean;
  files: string[];
}

const bridge = () => (typeof window !== 'undefined' ? window.strukt : undefined);
const errorText = (e: unknown) => (e instanceof Error ? e.message.replace(/^.*?Error: /, '') : String(e));
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Engine events after which a project's `.strukt/` may read differently. */
const CHANGED = new Set(['repo_config.changed']);
const SPACE_EVENTS = new Set([
  'repo_config.changed',
  'config_space.started',
  'config_space.added',
  'config_space.recognized',
  'space.ready',
  'space.archived',
  'space.restored',
  'space.status_changed',
]);

/** Calls `fn` for engine events of these types that concern this project. */
function useEngineEvents(projectId: string | null, types: Set<string>, fn: () => void) {
  const latest = useRef(fn);
  useEffect(() => {
    latest.current = fn;
  });
  useEffect(() => {
    const b = bridge();
    if (!b?.onEngineEvent || projectId === null) return;
    return b.onEngineEvent((e: BridgeEvent) => {
      if (!types.has(e.type)) return;
      const ids = (e.data as { projectIds?: unknown }).projectIds;
      const about = Array.isArray(ids)
        ? ids.includes(projectId)
        : e.type.startsWith('space.') || (e.data as { projectId?: unknown }).projectId === projectId;
      if (about || e.subjectId === projectId) latest.current();
    });
  }, [projectId, types]);
}

/**
 * Re-reads a screen when the repo's config space changed its `.strukt/` (an edit made there by
 * hand or by its agent, mirrored to this Mac). For dashboards, MCP connections, project settings.
 */
export function useConfigChanged(projectId: string | null, fn: () => void) {
  useEngineEvents(projectId, CHANGED, fn);
}

/** The repo's config space for a project, kept fresh as it changes. */
export function useConfigSpace(projectId: string | null) {
  const [status, setStatus] = useState<ConfigSpaceStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(() => {
    const b = bridge();
    if (!b || projectId === null) return Promise.resolve();
    return b
      .query<ConfigSpaceStatus>('configSpace.status', { projectId })
      .then((next) => {
        setStatus(next);
        setError(null);
      })
      .catch((e: unknown) => setError(errorText(e)));
  }, [projectId]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEngineEvents(projectId, SPACE_EVENTS, () => void refresh());
  return { status, error, refresh };
}

/** The action's words: Add to the config space, or Start a config space. */
export function configSpaceLabel(status: ConfigSpaceStatus | null, count?: number): string {
  const n = count === undefined ? '' : ` ${plural(count, 'file')}`;
  if (status?.space) return count === undefined ? 'Add to the config space' : `Add${n} to the config space`;
  return count === undefined ? 'Start a config space' : `Start a config space with${n}`;
}

/**
 * The confirm before any `.strukt/` change goes to the config space: the files, and where they
 * go. Without a config space, an open space that holds only `.strukt/` changes can become it.
 */
export function ConfigSpaceDialog({
  projectId,
  status,
  paths,
  onClose,
  onDone,
}: {
  projectId: string;
  status: ConfigSpaceStatus;
  /** Only these files (relative to `.strukt/`); every change not added yet when left out. */
  paths?: string[];
  onClose: () => void;
  onDone: (added: ConfigSpaceAdded) => void;
}) {
  const files = paths ? status.toAdd.filter((p) => paths.includes(p)) : status.toAdd;
  const [where, setWhere] = useState<string>('new');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const space = status.space;
  const candidate = status.candidates.find((c) => c.id === where) ?? null;
  async function confirm() {
    const b = bridge();
    if (!b) return;
    setBusy(true);
    setError(null);
    try {
      if (candidate) await b.write('configSpace.use', { projectId, spaceId: candidate.id, confirmed: true });
      const added = await b.write<ConfigSpaceAdded>('configSpace.add', {
        projectId,
        ...(paths ? { paths: files } : {}),
        confirmed: true,
      });
      onDone(added);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const starting = !space && !candidate;
  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={starting ? 'Start a config space' : 'Add to the config space'}
      description={
        space
          ? `Copied into ${space.title}, on ${space.branch}, not committed. You commit them there and open a draft PR.`
          : starting
            ? 'A new space on its own branch collects this repo’s .strukt/ changes. You commit them there and open a draft PR.'
            : `${candidate!.title} becomes the config space and takes these files, not committed.`
      }
      width={620}
      footer={
        <>
          <span className={s.meta} style={{ flex: 1 }}>
            Nothing is committed or pushed.
          </span>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!files.length} onClick={() => void confirm()}>
            {starting ? 'Start the config space' : `Add ${plural(files.length, 'file')}`}
          </Button>
        </>
      }
    >
      {!space && status.candidates.length ? (
        <div className={s.field}>
          <Label>Config space</Label>
          <div className={s.choices}>
            <button
              type="button"
              className={s.choice}
              aria-pressed={where === 'new'}
              onClick={() => setWhere('new')}
            >
              <b>A new config space</b>
              <small>On its own branch, from the default branch.</small>
            </button>
            {status.candidates.map((c) => (
              <button
                key={c.id}
                type="button"
                className={s.choice}
                aria-pressed={where === c.id}
                onClick={() => setWhere(c.id)}
              >
                <b>{c.title}</b>
                <small>
                  On {c.branch}. It holds only .strukt/ changes: {c.files.join(', ')}.
                </small>
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <div className={s.field}>
        <Label>{plural(files.length, 'file')}</Label>
        <div className={s.files}>
          {files.map((f) => (
            <div key={f}>
              <code>.strukt/{f}</code>
            </div>
          ))}
        </div>
      </div>
      {error ? <p className={s.err}>{error}</p> : null}
    </Dialog>
  );
}

/**
 * The button every "save to the repo" place uses. It reads the config space itself, says Add to
 * the config space or Start a config space, and confirms first. Nothing shows when there is no
 * change to add.
 */
export function ConfigSpaceButton({
  projectId,
  paths,
  size,
  variant,
  icon,
  label,
  fallback = null,
  onDone,
}: {
  projectId: string;
  paths?: string[];
  size?: 'sm';
  variant?: 'primary' | 'ghost';
  icon?: ReactNode;
  /** Shown instead of the action's words, wrapped as the caller likes. */
  label?: (text: string) => ReactNode;
  /** Shown when there is nothing to add. */
  fallback?: ReactNode;
  onDone?: (added: ConfigSpaceAdded) => void;
}) {
  const { status, refresh } = useConfigSpace(projectId);
  const [open, setOpen] = useState(false);
  if (!status?.available) return <>{fallback}</>;
  const files = paths ? status.toAdd.filter((p) => paths.includes(p)) : status.toAdd;
  if (!files.length) return <>{fallback}</>;
  const text = configSpaceLabel(status, paths ? undefined : files.length);
  return (
    <>
      <Button
        {...(size ? { size } : {})}
        {...(variant ? { variant } : {})}
        icon={icon ?? <FolderGit2 size={14} />}
        aria-label={text}
        onClick={() => setOpen(true)}
      >
        {label ? label(text) : text}
      </Button>
      {open ? (
        <ConfigSpaceDialog
          projectId={projectId}
          status={status}
          {...(paths ? { paths } : {})}
          onClose={() => setOpen(false)}
          onDone={(added) => {
            setOpen(false);
            void refresh();
            onDone?.(added);
          }}
        />
      ) : null}
    </>
  );
}

/**
 * A line under a setting saved in the repo: what to do with its files. Add to the config space
 * (or Start one) while they have changes it doesn't, or that they are in it already, with a way
 * to open it. Nothing when the repo has them as they are.
 */
export function ConfigSpaceNote({
  projectId,
  paths,
  className,
}: {
  projectId: string;
  /** The setting's files, relative to `.strukt/`; every file when left out. */
  paths?: string[];
  className?: string;
}) {
  const go = useUi((st) => st.go);
  const { status, refresh } = useConfigSpace(projectId);
  const [open, setOpen] = useState(false);
  if (!status?.available) return null;
  const toAdd = paths ? status.toAdd.filter((p) => paths.includes(p)) : status.toAdd;
  const waiting = paths ? status.waiting.filter((f) => paths.includes(f.path)) : status.waiting;
  const space = status.space;
  if (toAdd.length)
    return (
      <span className={clsx(s.note, className)}>
        <span>
          {paths ? '' : `${plural(toAdd.length, 'change')} `}
          {`${paths ? 'N' : 'n'}ot ${space ? 'in the config space' : 'committed'} yet.`}
        </span>
        <button type="button" className={s.lnk} onClick={() => setOpen(true)}>
          {configSpaceLabel(status)}
        </button>
        {open ? (
          <ConfigSpaceDialog
            projectId={projectId}
            status={status}
            {...(paths ? { paths: toAdd } : {})}
            onClose={() => setOpen(false)}
            onDone={() => {
              setOpen(false);
              void refresh();
            }}
          />
        ) : null}
      </span>
    );
  if (space && waiting.length)
    return (
      <span className={clsx(s.note, className)}>
        <Check size={14} aria-hidden />
        <span>
          {waiting.every((f) => f.state === 'committed') ? 'Committed in' : 'In'} the config space,{' '}
          {space.title}
          {space.pr?.key ? `, PR ${space.pr.key}` : ''}.
        </span>
        <button type="button" className={s.lnk} onClick={() => go({ space: space.id })}>
          Open the space
        </button>
      </span>
    );
  return null;
}

const WAITING_LABEL = { uncommitted: 'Not committed', committed: 'Committed' } as const;

/**
 * Saved in the repo's view of the config space: what waits there, files changed in both places,
 * or an open space that could be it, with a confirm.
 */
export function ConfigSpacePanel({
  projectId,
  status,
  onChanged,
}: {
  projectId: string;
  status: ConfigSpaceStatus;
  onChanged: () => void;
}) {
  const go = useUi((st) => st.go);
  const [offer, setOffer] = useState<ConfigSpaceStatus['candidates'][number] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const space = status.space;
  if (!space) {
    if (!status.candidates.length) return null;
    const c = status.candidates[0]!;
    return (
      <>
        <div className={s.pulled} role="status" aria-label="A space that could be the config space">
          <Info size={14} aria-hidden />
          <span>
            {c.title} holds only .strukt/ changes ({c.files.join(', ')}). Use it as this repo&apos;s config
            space?
          </span>
          <Button size="sm" onClick={() => setOffer(c)}>
            Use as the config space
          </Button>
        </div>
        {offer ? (
          <Dialog
            open
            onOpenChange={(o) => (o ? undefined : setOffer(null))}
            title={`Use ${offer.title} as the config space?`}
            description={`Changes to .strukt/ then collect in it, on ${offer.branch}. Nothing in it changes now.`}
            width={520}
            footer={
              <>
                <Button onClick={() => setOffer(null)}>Cancel</Button>
                <Button
                  variant="primary"
                  loading={busy}
                  onClick={async () => {
                    setBusy(true);
                    setError(null);
                    try {
                      await bridge()?.write('configSpace.use', {
                        projectId,
                        spaceId: offer.id,
                        confirmed: true,
                      });
                      setOffer(null);
                      onChanged();
                    } catch (e) {
                      setError(errorText(e));
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Use as the config space
                </Button>
              </>
            }
          >
            {error ? <p className={s.err}>{error}</p> : null}
          </Dialog>
        ) : null}
      </>
    );
  }
  return (
    <Card className={s.panel} aria-label="Config space">
      <div className={s.head}>
        <Label>Config space</Label>
        <Meta className={s.meta}>
          {space.title}
          <code>{space.branch}</code>
          {space.pr?.key ? `PR ${space.pr.key}` : null}
        </Meta>
        <Button size="sm" variant="ghost" onClick={() => go({ space: space.id })}>
          Open the space <ArrowRight size={14} aria-hidden />
        </Button>
      </div>
      {!space.ready ? (
        <div className={`${s.file} ${s.local}`}>
          <span className={s.what}>Setting up. Changes can be added once it&apos;s ready.</span>
        </div>
      ) : status.waiting.length ? (
        status.waiting.map((f) => (
          <div key={f.path} className={s.waitRow}>
            <code>.strukt/{f.path}</code>
            <span className={s.state}>{WAITING_LABEL[f.state]}</span>
          </div>
        ))
      ) : (
        <div className={s.waitRow}>
          <span className={s.what}>Nothing waits here yet.</span>
        </div>
      )}
      {status.conflicts.length ? (
        <div className={`${s.waitRow} ${s.clash}`} role="status">
          <TriangleAlert size={14} aria-hidden />
          <span>
            Changed here and in the config space: {status.conflicts.join(', ')}. Add this Mac&apos;s version,
            or edit it in the space.
          </span>
        </div>
      ) : null}
    </Card>
  );
}

/** What the bar says after files went to the config space. */
export function ConfigSpaceDone({ added }: { added: ConfigSpaceAdded }) {
  const go = useUi((st) => st.go);
  return (
    <span className={s.meta}>
      <Check size={14} aria-hidden /> {added.started ? 'Started' : 'Added to'} {added.title} with{' '}
      {plural(added.files.length, 'file')}. Commit them there, then open a draft PR.{' '}
      <Button size="sm" variant="ghost" onClick={() => go({ space: added.spaceId })}>
        Open the space
      </Button>
    </span>
  );
}
