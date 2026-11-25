import { Button, Dialog, Input, Meta, Segmented } from '@strukt/ui-kit';
import { clsx } from 'clsx';
import { Fragment, useCallback, useEffect, useState } from 'react';
import { bytes } from '../data/governor';
import type { Project, Space } from '../data/sample';
import { useWorkspace } from '../data/workspace';
import { useUi } from '../store';
import a from './Activity.module.css';

const bridgeOf = () => (typeof window !== 'undefined' ? window.strukt : undefined);
const clock = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
const when = (at: number) => {
  const d = new Date(at);
  return d.toDateString() === new Date().toDateString()
    ? clock(at)
    : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${clock(at)}`;
};
const ago = (at: number) => {
  const m = Math.max(0, Math.round((Date.now() - at) / 60_000));
  return m < 1
    ? 'just now'
    : m < 60
      ? `${m} min ago`
      : m < 48 * 60
        ? `${Math.round(m / 60)} h ago`
        : `${Math.round(m / 1440)} days ago`;
};

/** Reads from the engine while the tab is open; null offline (the tab says so). */
function useEngineRead<T>(
  path: Parameters<NonNullable<typeof window.strukt>['query']>[0],
  input: unknown,
  everyMs: number,
) {
  const source = useWorkspace((s) => s.source);
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = input === undefined ? undefined : JSON.stringify(input);
  const read = useCallback(async () => {
    const bridge = bridgeOf();
    if (!bridge || source !== 'engine') return;
    try {
      setData(await bridge.query<T>(path, key === undefined ? undefined : (JSON.parse(key) as unknown)));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [path, key, source]);
  useEffect(() => {
    const first = setTimeout(() => void read(), 0);
    const timer = setInterval(() => void read(), everyMs);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [read, everyMs]);
  return { data, error, read, offline: source !== 'engine' };
}

const Offline = () => <p className={a.emptyLine}>Connect to the engine to see this.</p>;

/* ---------------------------------- Disk ---------------------------------- */

interface FolderSize {
  allocated: number;
  shared: number;
  own: number;
  files: number;
}
interface DiskReport {
  at: number | null;
  measuring: boolean;
  clonesKnown: boolean;
  spaces: (FolderSize & {
    spaceId: string;
    title: string;
    projectId: string;
    lastActiveAt: number;
    unused: boolean;
  })[];
  strukt: (FolderSize & { label: string })[];
  total: FolderSize;
  error: string | null;
}

/** Disk: real sizes per space folder (APFS clones as shared) and an archive tool behind a confirm. */
export function ActivityDisk({ projects }: { projects: Project[] }) {
  const { data, error, read, offline } = useEngineRead<DiskReport>('activity.disk', undefined, 5000);
  const archiveSpace = useWorkspace((s) => s.archiveSpace);
  const [confirm, setConfirm] = useState(false);
  const [progress, setProgress] = useState<{ done: number; of: number; title: string } | null>(null);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  if (offline)
    return (
      <section className={a.card} aria-label="Disk">
        <div className={a.cardH}>
          <h2>Disk</h2>
        </div>
        <Offline />
      </section>
    );
  const unused = data?.spaces.filter((s) => s.unused) ?? [];
  const freed = unused.reduce((n, s) => n + s.own, 0);
  const project = (id: string) => projects.find((p) => p.id === id)?.name ?? '';

  const archive = async () => {
    setArchiveError(null);
    for (let i = 0; i < unused.length; i++) {
      const s = unused[i]!;
      setProgress({ done: i, of: unused.length, title: s.title });
      try {
        await archiveSpace(s.spaceId);
      } catch (e) {
        setArchiveError(`${s.title}: ${e instanceof Error ? e.message : String(e)}`);
        break;
      }
    }
    setProgress(null);
    setConfirm(false);
    await bridgeOf()
      ?.write('activity.measureDisk', {})
      .catch(() => {});
    await read();
  };

  return (
    <section className={a.card} aria-label="Disk">
      <div className={a.cardH}>
        <h2>Disk</h2>
        <span className={a.hsub}>
          {data?.at
            ? `${bytes(data.total.allocated)} in all, ${bytes(data.total.shared)} shared with clones, measured ${ago(data.at)}`
            : data?.measuring
              ? 'Measuring…'
              : ''}
        </span>
        <div className={a.r}>
          <Button
            size="sm"
            variant="ghost"
            loading={data?.measuring ?? false}
            onClick={() => void bridgeOf()?.write('activity.measureDisk', {}).then(read)}
          >
            Measure now
          </Button>
          <Button size="sm" disabled={!unused.length} onClick={() => setConfirm(true)}>
            Archive unused folders{unused.length ? ` (${unused.length})` : ''}
          </Button>
        </div>
      </div>
      {error || data?.error ? <p className={a.emptyLine}>{error ?? data?.error}</p> : null}
      {archiveError ? (
        <p className={clsx(a.emptyLine, a.errLine)}>Archive stopped at {archiveError}</p>
      ) : null}
      <table className={a.ptable}>
        <thead>
          <tr>
            <th>Folder</th>
            <th className={a.num}>Only here</th>
            <th className={a.num}>Shared</th>
            <th className={a.num}>On disk</th>
            <th className={a.num}>Last used</th>
          </tr>
        </thead>
        <tbody>
          <tr className={a.grp}>
            <td colSpan={5}>Spaces</td>
          </tr>
          {data?.spaces.map((s) => (
            <tr key={s.spaceId}>
              <td className={a.pname}>
                <Meta>
                  {s.title}
                  <span className={a.dim}>{project(s.projectId)}</span>
                </Meta>
                {s.unused ? <span className={a.tag}>unused</span> : null}
              </td>
              <td className={a.m}>{bytes(s.own)}</td>
              <td className={a.m}>{data.clonesKnown ? bytes(s.shared) : '—'}</td>
              <td className={a.m}>{bytes(s.allocated)}</td>
              <td className={a.m}>{ago(s.lastActiveAt)}</td>
            </tr>
          ))}
          {data && !data.spaces.length ? (
            <tr>
              <td colSpan={5} className={a.emptyCell}>
                No space has a folder right now.
              </td>
            </tr>
          ) : null}
          <tr className={a.grp}>
            <td colSpan={5}>Strukt</td>
          </tr>
          {data?.strukt.map((f) => (
            <tr key={f.label}>
              <td className={a.pname}>{f.label}</td>
              <td className={a.m}>{bytes(f.own)}</td>
              <td className={a.m}>{data.clonesKnown ? bytes(f.shared) : '—'}</td>
              <td className={a.m}>{bytes(f.allocated)}</td>
              <td className={a.m} />
            </tr>
          ))}
        </tbody>
      </table>
      <p className={a.tnote}>
        {data && !data.clonesKnown
          ? 'This volume can’t tell shared blocks apart, so every folder counts in full.'
          : 'Spaces clone their dependencies from the project, so most of their size is shared. Only here is what archiving frees.'}
      </p>
      <Dialog
        open={confirm}
        onOpenChange={(o) => !progress && setConfirm(o)}
        title={`Archive ${unused.length} unused space${unused.length === 1 ? '' : 's'}?`}
        description="Each keeps its branch and uncommitted work. You can restore it any time."
        footer={
          <>
            <Button variant="ghost" disabled={Boolean(progress)} onClick={() => setConfirm(false)}>
              Cancel
            </Button>
            <Button variant="primary" loading={Boolean(progress)} onClick={() => void archive()}>
              Archive and free {bytes(freed)}
            </Button>
          </>
        }
      >
        {progress ? (
          <div className={a.progress} role="status">
            <span>
              Archiving {progress.done + 1} of {progress.of}: {progress.title}
            </span>
            <div className={a.pbar}>
              <b style={{ width: `${(progress.done / progress.of) * 100}%` }} />
            </div>
          </div>
        ) : (
          <ul className={a.alist}>
            {unused.map((s) => (
              <li key={s.spaceId}>
                <span>{s.title}</span>
                <small>
                  last used {ago(s.lastActiveAt)}, frees {bytes(s.own)}
                </small>
              </li>
            ))}
          </ul>
        )}
      </Dialog>
    </section>
  );
}

/* ---------------------------------- Logs ---------------------------------- */

interface LogLine {
  at: number;
  level: string;
  part: string | null;
  message: string;
  details: Record<string, unknown>;
}
const LEVEL_TONE: Record<string, string> = { warn: 'yellow', error: 'red', fatal: 'red', debug: 'fg-lo' };

/** Logs: the daemon's log, filtered by level and text, redacted. */
export function ActivityLogs() {
  const [level, setLevel] = useState<'debug' | 'info' | 'warn' | 'error'>('info');
  const [text, setText] = useState('');
  const { data, error, offline } = useEngineRead<{ lines: LogLine[] }>(
    'activity.logs',
    { level, limit: 300, ...(text.trim() ? { text: text.trim() } : {}) },
    5000,
  );
  return (
    <section className={a.card} aria-label="Logs">
      <div className={a.cardH}>
        <h2>Daemon log</h2>
        <span className={a.hsub} title="Secrets are removed before anything is written">
          secrets are removed before anything is written
        </span>
        <div className={a.r}>
          <Input
            className={a.logSearch}
            placeholder="Filter"
            aria-label="Filter the log"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <Segmented
            label="Level"
            value={level}
            onChange={setLevel}
            options={[
              { value: 'debug', label: 'All' },
              { value: 'info', label: 'Info' },
              { value: 'warn', label: 'Warnings' },
              { value: 'error', label: 'Errors' },
            ]}
          />
        </div>
      </div>
      {offline ? <Offline /> : null}
      {error ? <p className={a.emptyLine}>{error}</p> : null}
      <div className={a.logs}>
        {data?.lines.map((l, i) => {
          const details = Object.keys(l.details).length ? JSON.stringify(l.details) : '';
          return (
            <div key={`${l.at}-${i}`} className={a.logRow}>
              <span className={a.tm}>{when(l.at)}</span>
              <span className={a.lvl} style={{ color: `var(--${LEVEL_TONE[l.level] ?? 'fg'})` }}>
                {l.level}
              </span>
              <span className={a.who}>{l.part ?? 'daemon'}</span>
              <span className={a.logMsg}>
                {l.message}
                {details ? <code title={details}>{details}</code> : null}
              </span>
            </div>
          );
        })}
        {data && !data.lines.length ? <p className={a.emptyLine}>Nothing matches.</p> : null}
      </div>
    </section>
  );
}

/* ---------------------------------- Runs ---------------------------------- */

interface Run {
  id: string;
  kind: 'setup' | 'checks' | 'ci';
  spaceId: string | null;
  startedAt: number;
  endedAt: number | null;
  outcome: 'running' | 'passed' | 'failed';
  summary: string;
  steps: { at: number; text: string }[];
}
const KIND: Record<Run['kind'], string> = { setup: 'Setup', checks: 'Checks', ci: 'CI' };
const OUTCOME: Record<Run['outcome'], [string, string]> = {
  running: ['running', 'cyan'],
  passed: ['passed', 'green'],
  failed: ['failed', 'red'],
};
const took = (r: Run) => {
  if (r.endedAt === null) return '—';
  const s = Math.round((r.endedAt - r.startedAt) / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
};

/** Runs: setup, local checks and CI, newest first, each with its steps. */
export function ActivityRuns({ spaces }: { spaces: Space[] }) {
  const { data, error, offline } = useEngineRead<Run[]>('activity.runs', { days: 30 }, 5000);
  const [open, setOpen] = useState<string | null>(null);
  const go = useUi((s) => s.go);
  const titleOf = (id: string | null) =>
    id ? (spaces.find((s) => s.id === id)?.title ?? 'Archived space') : '—';
  return (
    <section className={a.card} aria-label="Runs">
      <div className={a.cardH}>
        <h2>Runs</h2>
        <span className={a.hsub}>setup, local checks and CI in the last 30 days</span>
      </div>
      {offline ? <Offline /> : null}
      {error ? <p className={a.emptyLine}>{error}</p> : null}
      <table className={a.ptable}>
        <thead>
          <tr>
            <th>Run</th>
            <th>Space</th>
            <th className={a.num}>Started</th>
            <th className={a.num}>Took</th>
            <th className={a.num}>Result</th>
          </tr>
        </thead>
        <tbody>
          {data?.map((r) => {
            const [word, tone] = OUTCOME[r.outcome];
            return (
              <Fragment key={r.id}>
                <tr className={a.runRow} onClick={() => setOpen(open === r.id ? null : r.id)}>
                  <td>
                    <button type="button" className={a.tlink} aria-expanded={open === r.id}>
                      <span className={a.tag}>{KIND[r.kind]}</span> {r.summary}
                    </button>
                  </td>
                  <td>
                    {r.spaceId && spaces.some((s) => s.id === r.spaceId) ? (
                      <button
                        type="button"
                        className={a.tlink}
                        onClick={(e) => {
                          e.stopPropagation();
                          go({ space: r.spaceId! });
                        }}
                      >
                        {titleOf(r.spaceId)}
                      </button>
                    ) : (
                      titleOf(r.spaceId)
                    )}
                  </td>
                  <td className={a.m}>{when(r.startedAt)}</td>
                  <td className={a.m}>{took(r)}</td>
                  <td className={a.m} style={{ color: `var(--${tone})` }}>
                    {word}
                  </td>
                </tr>
                {open === r.id ? (
                  <tr>
                    <td colSpan={5} className={a.steps}>
                      {r.steps.length ? (
                        r.steps.map((s, i) => (
                          <div key={i}>
                            <span className={a.tm}>{clock(s.at)}</span> {s.text}
                          </div>
                        ))
                      ) : (
                        <div>No steps recorded.</div>
                      )}
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            );
          })}
          {data && !data.length ? (
            <tr>
              <td colSpan={5} className={a.emptyCell}>
                No runs yet. Setups and checks show here.
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </section>
  );
}
