import { Button, Dialog, IconButton, Select } from '@strukt/ui-kit';
import { clsx } from 'clsx';
import {
  Check,
  Code,
  GitBranch,
  GitBranchPlus,
  GitPullRequest,
  Hourglass,
  Search,
  MemoryStick,
  Play,
  Rocket,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { create } from 'zustand';
import { useGovernor } from '../data/governor';
import { useVibe } from '../data/prefs';
import { EDITOR_OFF, useWorkspace, type Environment, type NewSpaceInput } from '../data/workspace';
import { ProjectAvatar } from '../shell/Avatar';
import { useUi } from '../store';
import styles from './Projects.module.css';
import { PromptField } from '../ai/PromptField';
import { AUTONOMY_ICON, useAutonomyPick } from '../ai/Autonomy';
import {
  AUTONOMY_HINT,
  AUTONOMY_LABEL,
  AUTONOMY_LEVELS,
  DEFAULT_AUTONOMY,
  type AutonomyLevel,
} from '@strukt/shared/browser';

/** The branch a title (and ticket) becomes; the engine makes the same one, unique. */
export const slugFor = (title: string, ticket = '') => {
  const slug = (v: string) =>
    v
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  const words = slug(title).split('-').filter(Boolean).slice(0, 5).join('-');
  return [slug(ticket), words].filter(Boolean).join('-').slice(0, 60).replace(/-+$/, '') || 'space';
};

const START: { value: NewSpaceInput['start']; label: string; hint: string; icon: ReactNode }[] = [
  { value: 'start', label: 'Start', hint: 'The AI starts on your brief.', icon: <Rocket size={18} /> },
  {
    value: 'set_up_and_wait',
    label: 'Set up and wait',
    hint: 'The AI explains the plan and stops.',
    icon: <Hourglass size={18} />,
  },
  { value: 'blank', label: 'Blank', hint: 'Just the space. No prompt.', icon: <Square size={18} /> },
];

/** What a space started under memory pressure can still become: a brief in the queue. */
interface BriefFields {
  projectId: string;
  title: string;
  mode: 'editor' | 'ai';
  autonomy?: AutonomyLevel;
  environmentId?: string;
  instructions?: string;
}

/** Memory notes from spaces you just started, with what Queue it instead would queue. */
export const useMemoryNotes = create<{
  /** `queue`: Queue it instead is offered (memory was short, not only the slots full). */
  notes: Record<string, { note: string; brief: BriefFields; queue: boolean }>;
  put: (spaceId: string, note: string, brief: BriefFields, queue?: boolean) => void;
  drop: (spaceId: string) => void;
}>()((set) => ({
  notes: {},
  put: (spaceId, note, brief, queue = true) =>
    set((s) => ({ notes: { ...s.notes, [spaceId]: { note, brief, queue } } })),
  drop: (spaceId) =>
    set((s) => {
      const { [spaceId]: _gone, ...rest } = s.notes;
      return { notes: rest };
    }),
}));

/**
 * Under the header of a space you just started while memory was tight: what the governor did,
 * and Queue it instead (archive this fresh space and put it in the queue as a brief).
 */
export function MemoryNoteBanner({ spaceId }: { spaceId: string }) {
  const entry = useMemoryNotes((s) => s.notes[spaceId]);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  if (!entry) return null;
  const queue = async () => {
    setBusy(true);
    try {
      const ws = useWorkspace.getState();
      // A space still setting up can't be archived yet: wait for it (up to a minute).
      for (let i = 0; i < 120; i++) {
        await ws.refresh();
        const now = useWorkspace.getState().spaces.find((x) => x.id === spaceId);
        if (now?.engine?.status !== 'setting_up') break;
        await new Promise((r) => setTimeout(r, 500));
      }
      // Its first turn may have started: stop it, keeping what it did, then archive.
      await window.strukt!.write('ai.stop', { spaceId });
      await ws.archiveSpace(spaceId);
      await window.strukt!.write('queue.addBrief', entry.brief);
      useMemoryNotes.getState().drop(spaceId);
      useUi.getState().go({ view: 'work' });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };
  return (
    <div className={styles.memoryNote} role="status">
      {entry.queue ? <MemoryStick size={16} aria-hidden /> : <Hourglass size={16} aria-hidden />}
      <span className={styles.memoryNoteText}>
        {error ??
          (confirm
            ? `Stop and archive this new space, and add "${entry.brief.title}" to the queue?`
            : entry.note)}
      </span>
      {confirm ? (
        <>
          <Button size="sm" variant="primary" loading={busy} onClick={() => void queue()}>
            Archive and queue
          </Button>
          <Button size="sm" onClick={() => setConfirm(false)}>
            Keep it
          </Button>
        </>
      ) : (
        <>
          {entry.queue ? (
            <Button size="sm" onClick={() => setConfirm(true)}>
              Queue it instead
            </Button>
          ) : null}
          <IconButton
            label="Dismiss"
            icon={<X size={14} />}
            onClick={() => useMemoryNotes.getState().drop(spaceId)}
          />
        </>
      )}
    </div>
  );
}

interface BranchRow {
  name: string;
  remote: boolean;
  at: number;
  subject: string;
  inUse: boolean;
}

const since = (at: number) => {
  const d = Math.round((Date.now() - at) / 86_400_000);
  return d < 1 ? 'today' : d === 1 ? 'yesterday' : d < 30 ? `${d} days ago` : `${Math.round(d / 30)} mo ago`;
};

/** Pick an existing branch (newest first) or paste a PR's number or link to use its branch. */
function BranchPicker({
  projectId,
  value,
  onPick,
}: {
  projectId: string;
  value: string;
  onPick: (branch: string) => void;
}) {
  const [list, setList] = useState<BranchRow[] | null>(null);
  const [q, setQ] = useState('');
  const [pr, setPr] = useState<{ number: number; title: string; branch: string; state: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [looking, setLooking] = useState(false);
  // With no engine (sample data) there are no branches to read.
  const noEngine = !window.strukt;
  useEffect(() => {
    let live = true;
    if (!window.strukt) return;
    void window.strukt
      .query<BranchRow[]>('projects.branches', { projectId })
      .then((l) => live && setList(l))
      .catch((e: unknown) => live && (setList([]), setError(e instanceof Error ? e.message : String(e))));
    return () => {
      live = false;
    };
  }, [projectId]);
  const looksLikePr = /^#?\d{1,7}$/.test(q.trim()) || /\/pull\/\d+/.test(q);
  async function findPr() {
    setLooking(true);
    setError(null);
    try {
      const found = await window.strukt!.query<{
        number: number;
        title: string;
        branch: string;
        state: string;
      }>('projects.prBranch', { projectId, pr: q.trim() });
      setPr(found);
      onPick(found.branch);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLooking(false);
    }
  }
  const shown = (list ?? []).filter((b) => b.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className={styles.fbox}>
      <small>Branch or pull request</small>
      <div className={styles.pickerSearch}>
        <Search size={14} aria-hidden="true" />
        <input
          className={styles.bare}
          value={q}
          placeholder="Search, or paste a PR number or link"
          aria-label="Search branches or paste a pull request"
          spellCheck={false}
          onChange={(e) => {
            setQ(e.target.value);
            setPr(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && looksLikePr) {
              e.preventDefault();
              void findPr();
            }
          }}
        />
        {looksLikePr ? (
          <Button size="sm" loading={looking} onClick={() => void findPr()}>
            Find PR
          </Button>
        ) : null}
      </div>
      {error ? <p className={styles.err}>{error}</p> : null}
      <div className={styles.pickerList} role="listbox" aria-label="Branches">
        {pr ? (
          <div className={styles.pickerRow} role="option" aria-selected="true">
            <GitPullRequest size={14} aria-hidden="true" />
            <span className={styles.pickerName}>
              <b>
                #{pr.number} {pr.title}
              </b>
              <small>
                {pr.branch}
                {pr.state !== 'open' ? `, ${pr.state}` : ''}
              </small>
            </span>
            <Check size={14} className={styles.pickerCheck} aria-hidden="true" />
          </div>
        ) : noEngine ? (
          <p className={styles.pickerNote}>Branches show once Strukt is connected to its engine.</p>
        ) : list === null ? (
          <p className={styles.pickerNote}>Reading branches…</p>
        ) : shown.length === 0 ? (
          <p className={styles.pickerNote}>{q ? 'No branch matches.' : 'No other branches.'}</p>
        ) : (
          shown.slice(0, 60).map((b) => (
            <button
              key={b.name}
              type="button"
              role="option"
              aria-selected={value === b.name}
              disabled={b.inUse}
              className={styles.pickerRow}
              onClick={() => onPick(b.name)}
            >
              <GitBranch size={14} aria-hidden="true" />
              <span className={styles.pickerName}>
                <b>{b.name}</b>
                <small>
                  {b.inUse ? 'Open in a space' : `${since(b.at)}${b.remote ? ', on origin' : ''}`}
                </small>
              </span>
              {value === b.name ? (
                <Check size={14} className={styles.pickerCheck} aria-hidden="true" />
              ) : null}
            </button>
          ))
        )}
      </div>
    </div>
  );
}

/** New space (⌃⌘N): started by hand, it opens at once and never waits in the queue. */
export function NewSpace() {
  const dialog = useUi((s) => s.dialog);
  return dialog?.kind === 'newSpace' ? <NewSpaceDialog projectId={dialog.projectId} /> : null;
}

function NewSpaceDialog({ projectId: initial }: { projectId?: string }) {
  const { projects, spaces, source, loadEnvironments, createSpace } = useWorkspace();
  const close = () => useUi.getState().openDialog(null);
  const routeSpace = useUi((s) => ('space' in s.route ? s.route.space : undefined));
  const fromRoute = spaces.find((s) => s.id === routeSpace)?.projectId;
  const [projectId, setProjectId] = useState(initial ?? fromRoute ?? projects[0]?.id ?? '');
  const project = projects.find((p) => p.id === projectId);
  const [title, setTitle] = useState('');
  const [ticket, setTicket] = useState('');
  const [branch, setBranch] = useState<string | null>(null);
  /** A new branch, or an existing branch (or a PR's) opened as it is. */
  const [from, setFrom] = useState<'new' | 'existing'>('new');
  const [existing, setExisting] = useState('');
  const [envs, setEnvs] = useState<Environment[]>([]);
  /** "env:<id>" or "stack:<spaceId>". */
  const [basedOn, setBasedOn] = useState('');
  const [mode, setMode] = useState<'editor' | 'ai'>('editor');
  // A Vibe coder has no editor, so no choice to make: the space keeps the project's default view
  // for when they switch to Developer, and shows AI until then.
  const vibe = useVibe();
  const [start, setStart] = useState<NewSpaceInput['start']>('start');
  // The project's level for new spaces until you pick one (ADR 0058).
  const [projectLevel, setProjectLevel] = useState<AutonomyLevel>(DEFAULT_AUTONOMY);
  const [levelPick, setLevelPick] = useState<AutonomyLevel | null>(null);
  const autonomy = levelPick ?? projectLevel;
  const { pick: pickLevel, dialog: levelDialog } = useAutonomyPick(setLevelPick);
  const [brief, setBrief] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [editorOff, setEditorOff] = useState(false);
  const ids = {
    name: useId(),
    project: useId(),
    base: useId(),
    branch: useId(),
    ticket: useId(),
    brief: useId(),
  };

  useEffect(() => {
    let live = true;
    // The project's default view for new spaces: AI when its editor is off (ADR 0035).
    void window.strukt
      ?.query<{
        'spaces.defaultMode': 'editor' | 'ai';
        'editor.mode'?: string;
        'spaces.autonomy'?: AutonomyLevel;
      }>('settings.get', { projectId })
      .then((s) => {
        if (!live) return;
        const off = s['editor.mode'] === 'off';
        setEditorOff(off);
        setMode(off ? 'ai' : s['spaces.defaultMode']);
        setProjectLevel(s['spaces.autonomy'] ?? DEFAULT_AUTONOMY);
      })
      .catch(() => {});
    void loadEnvironments(projectId).then((list) => {
      if (!live) return;
      setEnvs(list);
      const pick = list.find((e) => e.useForNew) ?? list[0];
      setBasedOn(pick ? `env:${pick.id}` : '');
    });
    return () => {
      live = false;
    };
  }, [projectId, loadEnvironments]);

  const stackable = spaces.filter((s) => s.projectId === projectId && s.engine?.worktreePath);
  const branchShown = branch ?? (title.trim() || ticket.trim() ? slugFor(title, ticket) : '');
  const canCreate =
    Boolean(project && (from === 'existing' ? existing : title.trim())) && source === 'engine' && !busy;
  const level = useGovernor((s) => s.status.memory.level);
  const free = useGovernor((s) => s.status.memory.free);
  const tight = level !== 'ok';
  const briefFields = () => ({
    projectId,
    title: title.trim(),
    mode,
    autonomy,
    ...(basedOn.startsWith('env:') ? { environmentId: basedOn.slice(4) } : {}),
    ...(start !== 'blank' && brief.trim() ? { instructions: brief } : {}),
  });

  /** Queue it instead: a brief in the queue, started when memory and a slot allow. */
  async function queueInstead() {
    if (!canCreate) return;
    setBusy(true);
    setError(undefined);
    try {
      await window.strukt!.write('queue.addBrief', briefFields());
      close();
      useUi.getState().go({ view: 'work' });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  async function create() {
    if (!canCreate) return;
    setBusy(true);
    setError(undefined);
    try {
      const space = await createSpace(
        from === 'existing'
          ? {
              projectId,
              title: title.trim() || existing,
              mode,
              start,
              autonomy,
              fromBranch: existing,
              ...(ticket.trim() ? { ticket: ticket.trim() } : {}),
              ...(start !== 'blank' && brief.trim() ? { brief } : {}),
            }
          : {
              projectId,
              title: title.trim(),
              mode,
              start,
              autonomy,
              ...(basedOn.startsWith('env:') ? { environmentId: basedOn.slice(4) } : {}),
              ...(basedOn.startsWith('stack:') ? { stackedOn: basedOn.slice(6) } : {}),
              ...(ticket.trim() ? { ticket: ticket.trim() } : {}),
              ...(branch !== null && branch.trim() ? { branch: branch.trim() } : {}),
              ...(start !== 'blank' && brief.trim() ? { brief } : {}),
            },
      );
      close();
      if (space.memoryNote)
        useMemoryNotes
          .getState()
          .put(space.id, space.memoryNote, briefFields(), space.offerQueueInstead !== false);
      useUi.getState().go({ space: space.id });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  const nameField = (
    <label className={styles.fbox} htmlFor={ids.name}>
      <small>Name</small>
      <input
        id={ids.name}
        className={styles.titleInput}
        value={title}
        placeholder={
          from === 'existing' ? existing || 'Named after the branch you pick' : 'What are you working on?'
        }
        autoComplete="off"
        autoFocus
        maxLength={200}
        onChange={(e) => setTitle(e.target.value)}
      />
    </label>
  );

  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : close())}
      title="New space"
      description="Starts now and opens right away. Spaces you start yourself never wait in the queue."
      footer={
        <>
          <Button
            variant="ghost"
            disabled={!canCreate || from === 'existing'}
            onClick={() => void queueInstead()}
          >
            Queue it instead
          </Button>
          <span style={{ flex: 1 }} />
          <Button onClick={close}>Cancel</Button>
          <Button
            variant="primary"
            icon={<Play size={14} />}
            disabled={!canCreate}
            loading={busy}
            onClick={() => void create()}
          >
            Create and open
          </Button>
        </>
      }
    >
      <form
        className={styles.ns}
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <Choice label="Start from">
          <Card
            on={from === 'new'}
            onClick={() => setFrom('new')}
            icon={<GitBranchPlus size={18} />}
            title="New branch"
          >
            Fresh work from an environment.
          </Card>
          <Card
            on={from === 'existing'}
            onClick={() => setFrom('existing')}
            icon={<GitPullRequest size={18} />}
            title="Existing branch or PR"
          >
            Pick up work that already started.
          </Card>
        </Choice>
        {from === 'new' ? nameField : null}
        <div className={styles.grid}>
          <label className={styles.fbox} htmlFor={ids.project}>
            <small>Project</small>
            <Select
              id={ids.project}
              variant="bare"
              label="Project"
              value={projectId}
              onChange={(v) => {
                setProjectId(v);
                setBasedOn('');
                setExisting('');
              }}
              options={projects.map((p) => ({
                value: p.id,
                label: p.name,
                icon: <ProjectAvatar project={p} />,
              }))}
            />
          </label>
          {from === 'new' ? (
            <label className={styles.fbox} htmlFor={ids.base}>
              <small>Based on</small>
              <Select
                id={ids.base}
                variant="bare"
                label="Based on"
                value={basedOn}
                onChange={setBasedOn}
                options={[
                  ...(envs.length
                    ? []
                    : [{ value: '', label: `Main (${project?.defaultBranch ?? 'main'})` }]),
                  ...envs.map((e) => ({ value: `env:${e.id}`, label: `${e.name} (${e.baseBranch})` })),
                  ...stackable.map((sp) => ({
                    value: `stack:${sp.id}`,
                    label: sp.title,
                    description: sp.branch,
                    group: 'Stack on a space',
                  })),
                ]}
              />
            </label>
          ) : null}
          {from === 'new' ? (
            <label className={styles.fbox} htmlFor={ids.branch}>
              <small>Branch</small>
              <input
                id={ids.branch}
                className={clsx(styles.bare, styles.mono)}
                value={branchShown}
                placeholder="Made from the name"
                onChange={(e) => setBranch(e.target.value)}
                spellCheck={false}
              />
            </label>
          ) : null}
          <label className={styles.fbox} htmlFor={ids.ticket}>
            <small>Ticket</small>
            <input
              id={ids.ticket}
              className={styles.bare}
              value={ticket}
              placeholder="None, link one later"
              maxLength={40}
              onChange={(e) => setTicket(e.target.value)}
              spellCheck={false}
            />
          </label>
        </div>
        {from === 'existing' && project ? (
          <BranchPicker key={projectId} projectId={projectId} value={existing} onPick={setExisting} />
        ) : null}
        {from === 'existing' ? nameField : null}

        {vibe ? null : (
          <Choice label="Opens in">
            <Card
              on={mode === 'editor'}
              onClick={() => setMode('editor')}
              icon={<Code size={18} />}
              title="Editor"
              disabled={editorOff}
            >
              {editorOff ? `${EDITOR_OFF}.` : 'Code first, AI beside it.'}
            </Card>
            <Card on={mode === 'ai'} onClick={() => setMode('ai')} icon={<Sparkles size={18} />} title="AI">
              Conversation first, diffs on demand.
            </Card>
          </Choice>
        )}

        <Choice label="First prompt" three>
          {START.map((o) => (
            <Card
              key={o.value}
              on={start === o.value}
              onClick={() => setStart(o.value)}
              icon={o.icon}
              title={o.label}
            >
              {o.hint}
            </Card>
          ))}
        </Choice>

        <Choice label="Approvals" three>
          {AUTONOMY_LEVELS.map((level) => (
            <Card
              key={level}
              on={autonomy === level}
              onClick={() => pickLevel(level)}
              icon={AUTONOMY_ICON[level](18)}
              title={AUTONOMY_LABEL[level]}
            >
              {AUTONOMY_HINT[level]}
            </Card>
          ))}
        </Choice>
        {levelDialog}

        {start !== 'blank' ? (
          <label className={styles.fstack} htmlFor={ids.brief}>
            <span className={styles.lblUp}>Brief</span>
            <PromptField
              id={ids.brief}
              aria-label="Brief"
              value={brief}
              placeholder="What should be built, and how you'll know it's done. Optional."
              onChange={(e) => setBrief(e.target.value)}
            />
          </label>
        ) : null}

        <p className={styles.why}>
          {tight
            ? 'Memory is tight. It still starts now, and Strukt makes room by pausing idle editors.'
            : `Mac ${Math.round(free * 100)}% free. Starts now, outside the queue. The folder, dependencies and ports are set up while it opens.`}
        </p>
        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : null}
        {source !== 'engine' ? (
          <p className={styles.warn}>Creating spaces needs the Strukt app connected to its engine.</p>
        ) : null}
      </form>
    </Dialog>
  );
}

function Choice({ label, three, children }: { label: string; three?: boolean; children: ReactNode }) {
  return (
    <div role="radiogroup" aria-label={label}>
      <span className={styles.lblUp}>{label}</span>
      <div className={clsx(styles.cards, !three && styles.two)}>{children}</div>
    </div>
  );
}

function Card({
  on,
  onClick,
  icon,
  title,
  children,
  disabled,
}: {
  on: boolean;
  onClick: () => void;
  icon: ReactNode;
  title: string;
  children: ReactNode;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      aria-label={title}
      className={styles.card}
      onClick={onClick}
      disabled={disabled}
    >
      <span className={styles.cardIcon} aria-hidden="true">
        {icon}
      </span>
      <span>
        <b>{title}</b>
        <small>{children}</small>
      </span>
    </button>
  );
}
