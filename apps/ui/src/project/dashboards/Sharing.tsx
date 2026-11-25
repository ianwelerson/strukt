/**
 * Sharing dashboards (ADR 0032). A project's committed dashboard takes a structural change in a
 * space, the config space by default (ADR 0044): a card asks where it goes, a bar says it waits
 * there, with Open the space and Open a draft PR.
 * Home's dashboards can live in a repo the team connects: a card asks before each change is
 * shared as a draft PR, a bar says where it is, and the list says which repo they come from.
 * The plain-browser preview keeps all of it in memory.
 */
import type { DashboardSpec } from '@strukt/shared/browser';
import { Button, Dialog, Input, Menu, Segmented, Select, Spinner } from '@strukt/ui-kit';
import { clsx } from 'clsx';
import {
  CircleAlert,
  Ellipsis,
  ExternalLink,
  GitBranch,
  GitMerge,
  GitPullRequest,
  RefreshCw,
  Search,
  Share2,
  Unplug,
} from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { errorText } from '../../home/useHome';
import { useConfigSpace } from '../../projects/ConfigSpace';
import { useUi } from '../../store';
import { dashboardStyles as styles } from '@strukt/ui-kit/builder';

const bridge = () => (typeof window !== 'undefined' ? window.strukt : undefined);
const openLink = (url: string) => window.open(url, '_blank', 'noopener');

// ---------- shapes the engine sends ----------

/** A project dashboard's change waiting in a space (`dashboards.changes.list`). */
export interface SpaceChange {
  dashboardId: string;
  title: string;
  spaceId: string;
  spaceTitle: string;
  branch: string;
  state: 'uncommitted' | 'committed' | 'in_pr';
  pr: { url: string | null; key: string | null } | null;
  spec: DashboardSpec | null;
  what: string[];
}

/** What `dashboards.changes.save` answers. */
export interface ChangeSaved {
  to: 'main' | 'space';
  spec: DashboardSpec;
  change: { kind: 'none' | 'small' | 'structural'; what: string[] };
  space: { id: string; title: string; branch: string; reused: boolean } | null;
}

/** Your change to one of Home's shared dashboards. */
export interface HomeChange {
  dashboardId: string;
  title: string;
  kind: 'added' | 'changed' | 'removed';
  state: 'local' | 'in_review' | 'conflict' | 'closed' | 'failed';
  branch: string | null;
  pr: { number: number; url: string } | null;
  error: string | null;
  updatedAt: number;
}

/** `dashboards.repo.status`. */
export interface HomeRepo {
  connected: boolean;
  repo: {
    provider: string;
    hostName: string;
    owner: string;
    name: string;
    url: string;
    defaultBranch: string;
  } | null;
  path: string | null;
  headSha: string | null;
  fetchedAt: number | null;
  fetchError: string | null;
  changes: HomeChange[];
}

const NOT_CONNECTED: HomeRepo = {
  connected: false,
  repo: null,
  path: null,
  headSha: null,
  fetchedAt: null,
  fetchError: null,
  changes: [],
};

function ago(at: number | null): string {
  if (!at) return 'not fetched yet';
  const min = Math.floor((Date.now() - at) / 60_000);
  if (min < 1) return 'fetched just now';
  if (min < 60) return `fetched ${min}m ago`;
  const h = Math.floor(min / 60);
  return h < 24 ? `fetched ${h}h ago` : `fetched ${Math.floor(h / 24)}d ago`;
}

const cap = (s: string) => `${s.charAt(0).toUpperCase()}${s.slice(1)}`;

// ---------- project dashboards: changes in spaces ----------

/** The preview's changes in spaces, by project. */
const previewSpaceChanges = new Map<string, SpaceChange[]>();

export function useSpaceChanges(projectId: string | null) {
  const [changes, setChanges] = useState<SpaceChange[]>([]);
  const reload = useCallback(async () => {
    const b = bridge();
    let next: SpaceChange[] = [];
    try {
      if (projectId !== null)
        next = b
          ? await b.query<SpaceChange[]>('dashboards.changes.list', { projectId })
          : [...(previewSpaceChanges.get(projectId) ?? [])];
    } catch {
      next = [];
    }
    setChanges(next);
  }, [projectId]);
  useEffect(() => {
    // The list arrives after a tick, like the engine's answer.
    const t = setTimeout(() => void reload(), 0);
    return () => clearTimeout(t);
  }, [reload]);
  return { changes, reload };
}

/** Saves through the sharing rules: a small edit to the main checkout, a structural one to a space. */
async function saveChange(
  projectId: string,
  spec: DashboardSpec,
  spaceId: string | null,
): Promise<ChangeSaved> {
  const b = bridge();
  if (b)
    return b.write<ChangeSaved>('dashboards.changes.save', {
      projectId,
      spec,
      ...(spaceId ? { spaceId } : {}),
      confirmed: true,
    });
  const list = previewSpaceChanges.get(projectId) ?? [];
  const at = list.find((c) => c.dashboardId === spec.id);
  const space = at
    ? { id: at.spaceId, title: at.spaceTitle, branch: at.branch, reused: true }
    : {
        id: `spc_${spec.id}`,
        title: `Dashboard: ${spec.title}`,
        branch: `strukt/dashboard-${spec.id}`,
        reused: false,
      };
  const next: SpaceChange = {
    dashboardId: spec.id,
    title: spec.title,
    spaceId: space.id,
    spaceTitle: space.title,
    branch: space.branch,
    state: 'uncommitted',
    pr: null,
    spec,
    what: ['changes what this dashboard shows'],
  };
  previewSpaceChanges.set(projectId, [...list.filter((c) => c.dashboardId !== spec.id), next]);
  return { to: 'space', spec, change: { kind: 'structural', what: next.what }, space };
}

/**
 * The confirm card for a structural change to a committed dashboard: what changed and where it
 * goes. A new space by default, the dashboard's own space when it has one, or a space you pick.
 */
export function SpaceChangeDialog({
  open,
  projectId,
  spec,
  what,
  current,
  spaces,
  onClose,
  onSaved,
}: {
  open: boolean;
  projectId: string;
  spec: DashboardSpec | null;
  what: string[];
  /** The space this dashboard's change already waits in. */
  current: SpaceChange | null;
  /** This project's open spaces. */
  spaces: { id: string; title: string; branch: string }[];
  onClose: () => void;
  onSaved: (saved: ChangeSaved) => void;
}) {
  const id = useId();
  const { status: configStatus } = useConfigSpace(open ? projectId : null);
  const [where, setWhere] = useState('new');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) {
      setWhere(current?.spaceId ?? 'new');
      setErr(null);
    }
  }
  if (!spec) return null;
  // Without a space you pick, the change goes to the config space (ADR 0044), or starts it.
  const config = configStatus?.space ?? null;
  const options = [
    ...(current
      ? []
      : [
          {
            value: 'new',
            label: config ? `The config space, ${config.title}` : 'A new config space on strukt/config',
          },
        ]),
    ...spaces
      .filter((s) => s.id !== config?.id || current?.spaceId === s.id)
      .map((s) => ({
        value: s.id,
        label: s.id === current?.spaceId ? `${s.title}, where its change waits` : s.title,
      })),
  ];
  const toConfig = where === 'new' && !current;
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      width={520}
      title={
        toConfig
          ? `${config ? 'Add' : 'Start a config space with'} this change to ${spec.title}?`
          : `Put this change to ${spec.title} in a space?`
      }
      description={
        toConfig && config
          ? `It changes what your team’s dashboard shows, so it goes in the config space, ${config.title}, for review. The main checkout stays as it is. Commit it there, then open a draft PR.`
          : toConfig
            ? 'It changes what your team’s dashboard shows, so it starts the config space, where this repo’s .strukt/ changes collect for review. The main checkout stays as it is.'
            : 'It changes what your team’s dashboard shows, so it goes on its own branch for review. The main checkout stays as it is. Commit it in the space, then open a draft PR.'
      }
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Keep editing
          </Button>
          <Button
            variant="primary"
            loading={busy}
            icon={<GitBranch size={14} />}
            onClick={async () => {
              setBusy(true);
              setErr(null);
              try {
                onSaved(await saveChange(projectId, spec, where === 'new' ? null : where));
              } catch (e) {
                setErr(errorText(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            {toConfig ? (config ? 'Add to the config space' : 'Start a config space') : 'Put it in the space'}
          </Button>
        </>
      }
    >
      {what.length ? (
        <ul className={styles.changeList} aria-label="What changed">
          {what.map((w) => (
            <li key={w}>{cap(w)}</li>
          ))}
        </ul>
      ) : null}
      {options.length > 1 ? (
        <div className={styles.if}>
          <label htmlFor={id}>Space</label>
          <Select id={id} label="Space" value={where} onChange={setWhere} options={options} />
        </div>
      ) : null}
      <p className={styles.fhint}>Your own range and filter stay on your Mac and aren’t part of it.</p>
      {err ? (
        <span className={styles.ferr} role="alert">
          {err}
        </span>
      ) : null}
    </Dialog>
  );
}

/** The bar under a project dashboard's header while its change waits in a space. */
export function SpaceChangeBar({ change }: { change: SpaceChange }) {
  const go = useUi((s) => s.go);
  const openDialog = useUi((s) => s.openDialog);
  const text =
    change.state === 'in_pr'
      ? `Your change is in a draft PR${change.pr?.key ? ` ${change.pr.key}` : ''} from ${change.spaceTitle}.`
      : change.state === 'committed'
        ? `Your change is committed on ${change.branch}. Open a draft PR so your team can review it.`
        : `Your change waits in ${change.spaceTitle}, not committed yet. Commit it there. This shows the main checkout’s version.`;
  return (
    <div className={clsx(styles.approve, styles.shareBar)} role="status" aria-label="Change in a space">
      <GitBranch size={14} aria-hidden />
      <span>{text}</span>
      <div className={styles.shareActs}>
        {change.state === 'committed' ? (
          <Button
            size="sm"
            icon={<GitPullRequest size={14} />}
            onClick={() => openDialog({ kind: 'openPr', spaceId: change.spaceId })}
          >
            Open a draft PR
          </Button>
        ) : null}
        {change.state === 'in_pr' && change.pr?.url ? (
          <Button size="sm" icon={<ExternalLink size={14} />} onClick={() => openLink(change.pr!.url!)}>
            Open the PR
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" onClick={() => go({ space: change.spaceId })}>
          Open the space
        </Button>
      </div>
    </div>
  );
}

// ---------- Home: the shared repo ----------

interface HomeRepoState {
  status: HomeRepo | null;
  /** Busy fetching now. */
  fetching: boolean;
  error: string | null;
  load: () => Promise<void>;
  fetchNow: () => Promise<void>;
}

/** The preview's repo: not connected until you connect one. */
let previewRepo: HomeRepo = NOT_CONNECTED;
export const previewHomeRepo = {
  get: () => previewRepo,
  set: (next: HomeRepo) => {
    previewRepo = next;
    void useHomeRepo.getState().load();
  },
};

export const useHomeRepo = create<HomeRepoState>()((set, get) => ({
  status: null,
  fetching: false,
  error: null,
  async load() {
    const b = bridge();
    try {
      set({ status: b ? await b.query<HomeRepo>('dashboards.repo.status') : previewRepo, error: null });
    } catch (e) {
      set({ status: NOT_CONNECTED, error: errorText(e) });
    }
  },
  async fetchNow() {
    const b = bridge();
    if (!get().status?.connected || get().fetching) return;
    set({ fetching: true });
    try {
      if (b) {
        const out = await b.write<{ moved: boolean; status: HomeRepo }>('dashboards.repo.fetch', {});
        set({ status: out.status, error: null });
      } else set({ status: { ...previewRepo, fetchedAt: Date.now() } });
    } catch (e) {
      set({ error: errorText(e) });
    } finally {
      set({ fetching: false });
    }
  },
}));

/** Loads the repo's state, and fetches when the window comes back to the front (at most once a minute). */
export function useHomeRepoSync(enabled: boolean, onMoved: () => void) {
  const status = useHomeRepo((s) => s.status);
  const last = useRef(0);
  const head = useRef<string | null>(null);
  useEffect(() => {
    if (enabled) void useHomeRepo.getState().load();
  }, [enabled]);
  useEffect(() => {
    if (!status) return;
    if (head.current !== null && status.headSha !== head.current) onMoved();
    head.current = status.headSha;
  }, [status, onMoved]);
  useEffect(() => {
    if (!enabled) return;
    const onFocus = () => {
      if (Date.now() - last.current < 60_000) return;
      last.current = Date.now();
      void useHomeRepo.getState().fetchNow();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [enabled]);
  return status;
}

/** What Home's list says about the repo, with Fetch now and Disconnect, or Connect a repo. */
export function HomeRepoAside({
  onConnect,
  onDisconnect,
}: {
  onConnect: () => void;
  onDisconnect: () => void;
}) {
  const status = useHomeRepo((s) => s.status);
  const fetching = useHomeRepo((s) => s.fetching);
  if (!status) return null;
  if (!status.connected || !status.repo)
    return (
      <button type="button" className={clsx(styles.dli, styles.add)} onClick={onConnect}>
        <Share2 size={16} aria-hidden />
        <span>
          <b>Connect a repo for Home dashboards</b>
          <small>Share them with your team through PRs</small>
        </span>
      </button>
    );
  const slug = `${status.repo.owner}/${status.repo.name}`;
  return (
    <div className={styles.repoRow} aria-label="Home dashboards repo">
      <GitBranch size={16} aria-hidden />
      <span>
        <b>{slug}</b>
        <small className={status.fetchError ? styles.repoErr : undefined}>
          {fetching
            ? 'Fetching…'
            : (status.fetchError ?? `${cap(ago(status.fetchedAt))}, ${status.repo.defaultBranch}`)}
        </small>
      </span>
      <Menu
        align="end"
        trigger={
          <Button size="sm" variant="ghost" icon={<Ellipsis size={14} />} aria-label="More for the repo" />
        }
        items={[
          {
            label: 'Fetch now',
            icon: <RefreshCw size={14} />,
            onSelect: () => void useHomeRepo.getState().fetchNow(),
          },
          {
            label: `Open ${slug}`,
            icon: <ExternalLink size={14} />,
            onSelect: () => openLink(status.repo!.url),
          },
          { label: 'Disconnect…', icon: <Unplug size={14} />, onSelect: onDisconnect, separatorBefore: true },
        ]}
      />
    </div>
  );
}

const shareWords = (c: HomeChange) =>
  c.kind === 'removed' ? `Delete ${c.title}` : c.kind === 'added' ? `Add ${c.title}` : `Change ${c.title}`;

/** The confirm card before a Home change is shared: a branch, a push and a draft PR. */
export function ShareDialog({
  open,
  change,
  onClose,
}: {
  open: boolean;
  change: HomeChange | null;
  onClose: () => void;
}) {
  const status = useHomeRepo((s) => s.status);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) setErr(null);
  }
  if (!change || !status?.repo) return null;
  const slug = `${status.repo.owner}/${status.repo.name}`;
  const again = change.pr && change.state !== 'closed';
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      width={500}
      title={`Share this change with your team?`}
      description={
        again
          ? `Strukt adds a commit to ${change.branch} and pushes it. PR #${change.pr!.number} shows it.`
          : `Strukt commits it on a new branch of ${slug}, pushes it and opens a draft PR. Someone reviews it and merges it into ${status.repo.defaultBranch}.`
      }
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Keep it on this Mac
          </Button>
          <Button
            variant="primary"
            loading={busy}
            icon={<GitPullRequest size={14} />}
            onClick={async () => {
              setBusy(true);
              setErr(null);
              try {
                await share(change.dashboardId);
                onClose();
              } catch (e) {
                setErr(errorText(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            {again ? 'Commit and push' : 'Commit and open draft PR'}
          </Button>
        </>
      }
    >
      <div className={styles.shareWhat}>
        <b>{shareWords(change)}</b>
        <small>Everyone who connected {slug} gets it once it’s merged. Strukt never merges it.</small>
      </div>
      <p className={styles.fhint}>
        Fetched values, approvals and your own range and filter stay on your Mac.
      </p>
      {err ? (
        <span className={styles.ferr} role="alert">
          {err}
        </span>
      ) : null}
    </Dialog>
  );
}

async function share(dashboardId: string): Promise<void> {
  const b = bridge();
  if (b) await b.write('dashboards.repo.share', { dashboardId, confirmed: true });
  else {
    const n = Math.max(0, ...previewRepo.changes.map((c) => c.pr?.number ?? 0)) + 1;
    const r = previewRepo.repo!;
    previewHomeRepo.set({
      ...previewRepo,
      changes: previewRepo.changes.map((c) =>
        c.dashboardId === dashboardId
          ? {
              ...c,
              state: 'in_review',
              branch: c.branch ?? `strukt/dashboards/${dashboardId}`,
              pr: c.pr ?? { number: n, url: `https://github.com/${r.owner}/${r.name}/pull/${n}` },
            }
          : c,
      ),
    });
    return;
  }
  await useHomeRepo.getState().load();
}

async function resolve(dashboardId: string, keep: 'mine' | 'main'): Promise<void> {
  const b = bridge();
  if (b) await b.write('dashboards.repo.resolve', { dashboardId, keep, confirmed: true });
  else
    previewHomeRepo.set({
      ...previewRepo,
      changes:
        keep === 'main'
          ? previewRepo.changes.filter((c) => c.dashboardId !== dashboardId)
          : previewRepo.changes.map((c) =>
              c.dashboardId === dashboardId ? { ...c, state: c.pr ? 'in_review' : 'local' } : c,
            ),
    });
  await useHomeRepo.getState().load();
}

/** Records a change in the preview, the way the engine keeps one after a save. */
export function previewStage(spec: DashboardSpec | null, id: string, title: string) {
  if (bridge() || !previewRepo.connected) return;
  const before = previewRepo.changes.find((c) => c.dashboardId === id);
  const next: HomeChange = {
    dashboardId: id,
    title: spec?.title ?? title,
    kind: spec ? (before?.kind === 'added' ? 'added' : 'changed') : 'removed',
    state: before?.state === 'conflict' ? 'conflict' : 'local',
    branch: before?.branch ?? null,
    pr: before?.pr ?? null,
    error: null,
    updatedAt: Date.now(),
  };
  previewHomeRepo.set({
    ...previewRepo,
    changes: [...previewRepo.changes.filter((c) => c.dashboardId !== id), next],
  });
}

/** The bar under a Home dashboard's header while your change isn't on the default branch yet. */
export function HomeChangeBar({ change, onShare }: { change: HomeChange; onShare: () => void }) {
  const status = useHomeRepo((s) => s.status);
  const [busy, setBusy] = useState<'mine' | 'main' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const branch = status?.repo?.defaultBranch ?? 'main';
  const settle = async (keep: 'mine' | 'main') => {
    setBusy(keep);
    setErr(null);
    try {
      await resolve(change.dashboardId, keep);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  const text =
    change.state === 'in_review'
      ? `Waiting for review in PR #${change.pr?.number}. Your team sees it once it’s merged.`
      : change.state === 'conflict'
        ? `${change.title} changed on ${branch} while yours waited. Keep yours or take theirs.`
        : change.state === 'closed'
          ? `PR #${change.pr?.number} was closed without merging. Share it again or drop it.`
          : change.state === 'failed'
            ? `Not shared: ${change.error ?? 'it didn’t go through.'}`
            : 'Only on this Mac. Your team doesn’t see this change yet.';
  const warn = change.state === 'conflict' || change.state === 'failed' || change.state === 'closed';
  return (
    <div
      className={clsx(styles.approve, styles.shareBar, !warn && styles.shareInfo)}
      role="status"
      aria-label="Your change"
    >
      {warn ? <CircleAlert size={14} aria-hidden /> : <GitPullRequest size={14} aria-hidden />}
      <span>
        {text}
        {err ? <span className={styles.ferr}> {err}</span> : null}
      </span>
      <div className={styles.shareActs}>
        {change.state === 'conflict' ? (
          <>
            <Button
              size="sm"
              loading={busy === 'mine'}
              icon={<GitMerge size={14} />}
              onClick={() => void settle('mine')}
            >
              Keep mine
            </Button>
            <Button size="sm" variant="ghost" loading={busy === 'main'} onClick={() => void settle('main')}>
              Take theirs
            </Button>
          </>
        ) : null}
        {change.state === 'local' || change.state === 'failed' || change.state === 'closed' ? (
          <Button size="sm" icon={<Share2 size={14} />} onClick={onShare}>
            {change.state === 'local' ? 'Share…' : 'Share again…'}
          </Button>
        ) : null}
        {change.state === 'closed' ? (
          <Button size="sm" variant="ghost" loading={busy === 'main'} onClick={() => void settle('main')}>
            Drop it
          </Button>
        ) : null}
        {change.pr && change.state !== 'closed' ? (
          <Button
            size="sm"
            variant="ghost"
            icon={<ExternalLink size={14} />}
            onClick={() => openLink(change.pr!.url)}
          >
            Open PR #{change.pr.number}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

// ---------- connecting a repo ----------

interface HostRepo {
  owner: string;
  name: string;
  description: string | null;
  private: boolean;
  archived: boolean;
}

/**
 * Connect a repo for Home dashboards: pick one of your repos on the code host or paste a link,
 * or create one. The last step says where it is cloned and what happens, before Connect.
 */
export function ConnectRepoDialog({
  open,
  localCount,
  onClose,
  onConnected,
}: {
  open: boolean;
  /** Dashboards on this Mac now: they wait to be shared once connected. */
  localCount: number;
  onClose: () => void;
  onConnected: () => void;
}) {
  const nameId = useId();
  const ownerId = useId();
  const [mode, setMode] = useState<'pick' | 'create'>('pick');
  const [list, setList] = useState<{ hostName: string; repos: HostRepo[] } | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [owners, setOwners] = useState<{ login: string }[] | null>(null);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const [owner, setOwner] = useState('');
  const [name, setName] = useState('home-dashboards');
  const [isPrivate, setPrivate] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [wasOpen, setWasOpen] = useState(false);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) {
      setPicked(null);
      setErr(null);
      setQuery('');
    }
  }

  useEffect(() => {
    if (!open) return;
    const b = bridge();
    let live = true;
    if (!b) {
      // The preview's repos, after a tick like the engine's answer.
      const t = setTimeout(() => {
        setList({
          hostName: 'GitHub',
          repos: [
            {
              owner: 'acme',
              name: 'dashboards',
              description: 'Team dashboards',
              private: true,
              archived: false,
            },
            { owner: 'acme', name: 'web', description: null, private: true, archived: false },
          ],
        });
        setOwners([{ login: 'you' }, { login: 'acme' }]);
        setOwner('acme');
      }, 0);
      return () => clearTimeout(t);
    }
    b.query<{ hostName: string; repos: HostRepo[] }>('projects.hostRepos')
      .then((l) => live && setList(l))
      .catch((e: unknown) => live && setListError(errorText(e)));
    b.query<{ owners: { login: string }[] }>('projects.repoOwners')
      .then((o) => {
        if (!live) return;
        setOwners(o.owners);
        setOwner((cur) => cur || o.owners[0]?.login || '');
      })
      .catch(() => live && setOwners([]));
    return () => {
      live = false;
    };
  }, [open]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const all = (list?.repos ?? []).filter((r) => !r.archived);
    return (q ? all.filter((r) => `${r.owner}/${r.name}`.toLowerCase().includes(q)) : all).slice(0, 30);
  }, [list, query]);
  const hostName = list?.hostName ?? 'GitHub';
  const typed = query.trim();
  const target =
    mode === 'create'
      ? owner && name.trim()
        ? `${owner}/${name.trim()}`
        : null
      : (picked ?? (/\//.test(typed) ? typed : null));

  const connect = async () => {
    if (!target) return;
    setBusy(true);
    setErr(null);
    try {
      const b = bridge();
      if (b)
        await b.write('dashboards.repo.connect', {
          repo: target,
          ...(mode === 'create' ? { create: { private: isPrivate } } : {}),
          confirmed: true,
        });
      else {
        const [o, n] = target.split('/');
        previewHomeRepo.set({
          connected: true,
          repo: {
            provider: 'github',
            hostName: 'GitHub',
            owner: o!,
            name: n!,
            url: `https://github.com/${target}`,
            defaultBranch: 'main',
          },
          path: '~/Library/Application Support/strukt/home-dashboards',
          headSha: 'abc123',
          fetchedAt: Date.now(),
          fetchError: null,
          changes: [],
        });
      }
      await useHomeRepo.getState().load();
      onConnected();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      width={560}
      title="Connect a repo for Home dashboards"
      description="Your team shares one repo. Home shows its dashboards, and each change you make goes in a draft PR for review."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} disabled={!target} onClick={() => void connect()}>
            {mode === 'create' ? 'Create and connect' : 'Connect'}
          </Button>
        </>
      }
    >
      <Segmented
        label="Repo"
        value={mode}
        onChange={(m) => {
          setMode(m);
          setErr(null);
        }}
        options={[
          { value: 'pick', label: 'Pick a repo' },
          { value: 'create', label: 'Create a repo' },
        ]}
      />
      {mode === 'pick' ? (
        <>
          <div className={styles.repoSearch}>
            <Search size={15} aria-hidden />
            <input
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPicked(null);
              }}
              placeholder="Search your repos, or paste owner/name or a link"
              aria-label={`Search your repos on ${hostName}`}
            />
          </div>
          {listError ? (
            <p className={styles.fhint}>{listError} A repo still connects by its link.</p>
          ) : list === null ? (
            <p className={styles.fhint}>
              <Spinner /> Reading your repos on {hostName}…
            </p>
          ) : (
            <div className={styles.repoList} role="listbox" aria-label={`Your repos on ${hostName}`}>
              {shown.map((r) => {
                const slug = `${r.owner}/${r.name}`;
                return (
                  <button
                    key={slug}
                    type="button"
                    role="option"
                    aria-selected={picked === slug}
                    className={clsx(styles.repoOpt, picked === slug && styles.on)}
                    onClick={() => setPicked(slug)}
                  >
                    <b>{slug}</b>
                    <small>{r.description ?? (r.private ? 'Private' : 'Public')}</small>
                  </button>
                );
              })}
              {!shown.length ? (
                <p className={styles.fhint}>No repo matches. Paste owner/name to use it.</p>
              ) : null}
            </div>
          )}
        </>
      ) : (
        <div className={styles.repoCreate}>
          <div className={styles.if}>
            <label htmlFor={ownerId}>Owner</label>
            <Select
              id={ownerId}
              label="Owner"
              value={owner}
              onChange={setOwner}
              options={(owners ?? []).map((o) => ({ value: o.login, label: o.login }))}
            />
          </div>
          <div className={styles.if}>
            <label htmlFor={nameId}>Name</label>
            <Input id={nameId} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <Segmented
            label="Visibility"
            value={isPrivate ? 'private' : 'public'}
            onChange={(v) => setPrivate(v === 'private')}
            options={[
              { value: 'private', label: 'Private' },
              { value: 'public', label: 'Public' },
            ]}
          />
        </div>
      )}
      {target ? (
        <ul className={styles.changeList} aria-label="What connecting does">
          <li>Clones {target} into Strukt’s data folder, never inside a project.</li>
          <li>Home’s dashboards then come from its default branch, fetched every few minutes.</li>
          {mode === 'create' ? <li>Creates it empty, with a first commit holding a README.</li> : null}
          {localCount ? (
            <li>
              {localCount === 1
                ? 'Your dashboard on this Mac waits for you to share it.'
                : `Your ${localCount} dashboards on this Mac wait for you to share them.`}
            </li>
          ) : null}
        </ul>
      ) : null}
      {err ? (
        <span className={styles.ferr} role="alert">
          {err}
        </span>
      ) : null}
    </Dialog>
  );
}

/** Disconnecting goes back to the dashboards on this Mac. Open PRs stay on the code host. */
export function DisconnectDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const status = useHomeRepo((s) => s.status);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!status?.repo) return null;
  const slug = `${status.repo.owner}/${status.repo.name}`;
  const unshared = status.changes.filter((c) => c.state !== 'in_review').length;
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={`Disconnect ${slug}?`}
      description={`Home goes back to the dashboards on this Mac. Strukt removes its clone. ${
        unshared
          ? `${unshared === 1 ? 'One change that isn’t shared goes' : `${unshared} changes that aren’t shared go`} with it.`
          : 'Open PRs stay on the code host.'
      }`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Keep it
          </Button>
          <Button
            variant="danger"
            loading={busy}
            onClick={async () => {
              setBusy(true);
              setErr(null);
              try {
                const b = bridge();
                if (b) await b.write('dashboards.repo.disconnect', { confirmed: true });
                else previewHomeRepo.set(NOT_CONNECTED);
                await useHomeRepo.getState().load();
                onClose();
              } catch (e) {
                setErr(errorText(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            Disconnect
          </Button>
        </>
      }
    >
      {err ? (
        <span className={styles.ferr} role="alert">
          {err}
        </span>
      ) : null}
    </Dialog>
  );
}
