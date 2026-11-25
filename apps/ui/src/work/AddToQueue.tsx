import { Button, Dialog, Label, Menu, Segmented } from '@strukt/ui-kit';
import {
  ChevronDown,
  Code,
  GitBranch,
  MemoryStick,
  Paperclip,
  Plus,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { STATUS_LABEL } from '../data/sample';
import { useWorkspace, type Environment } from '../data/workspace';
import { ProjectAvatar } from '../shell/Avatar';
import { useUi, type OpenDialog } from '../store';
import { WHEN_LABEL, type DependencyPolicy, type QueueRow, type WorkCard } from './types';
import { useWork } from './useWork';
import { ItemFields } from './ItemFields';
import { ProviderIcon } from './WorkView';
import w from './Work.module.css';
import { PromptField } from '../ai/PromptField';
import { AUTONOMY_ICON, useAutonomyPick } from '../ai/Autonomy';
import {
  AUTONOMY_HINT,
  AUTONOMY_LABEL,
  AUTONOMY_LEVELS,
  DEFAULT_AUTONOMY,
  type AutonomyLevel,
} from '@strukt/shared/browser';

/** A file's bytes as base64, for the bridge. */
function base64Of(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
    reader.onerror = () => reject(reader.error ?? new Error('The file could not be read.'));
    reader.readAsDataURL(file);
  });
}

type QueueDialog = Extract<OpenDialog, { kind: 'queue' }>;

/** Add to Up next (⌃⌘⇧N or New brief): a brief, a tracker item, or changing a queued item. */
export function AddToQueue() {
  const dialog = useUi((s) => s.dialog);
  return dialog?.kind === 'queue' ? <AddToQueueDialog key={JSON.stringify(dialog)} dialog={dialog} /> : null;
}

const WHEN_HINT: Record<DependencyPolicy, string> = {
  ready_for_review: 'Its PR is ready. Branch from its branch.',
  handed_off: 'Its space finished and is idle.',
  merged: 'Its PR is merged. Branch from the environment base.',
};

interface Candidate {
  ref: string;
  key: string | null;
  title: string;
  provider: string | null;
  projectId: string | null;
  state: string;
}

function AddToQueueDialog({ dialog }: { dialog: QueueDialog }) {
  const close = () => useUi.getState().openDialog(null);
  const { projects, spaces, loadEnvironments } = useWorkspace();
  const board = useWork((s) => s.board);
  const act = useWork((s) => s.act);
  const routeSpace = useUi((s) => ('space' in s.route ? s.route.space : undefined));
  const item: WorkCard | undefined = board?.cards.find(
    (c) =>
      (dialog.workItemId && c.workItemId === dialog.workItemId) ||
      (dialog.itemId && c.queueItemId === dialog.itemId),
  );
  const [row, setRow] = useState<QueueRow | null>(null);
  const brief = dialog.mode === 'brief' || (dialog.mode === 'edit' && !item?.workItemId && !row?.workItem);
  const fallbackProject =
    dialog.projectId ??
    item?.projectId ??
    spaces.find((s) => s.id === routeSpace)?.projectId ??
    projects[0]?.id ??
    '';
  const [title, setTitle] = useState(item?.title ?? '');
  const [instructions, setInstructions] = useState('');
  // A brief's files: the ones it has, the ones you add and the ones you take off.
  const [kept, setKept] = useState<string[]>([]);
  const [dropped, setDropped] = useState<string[]>([]);
  const [added, setAdded] = useState<File[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const [projectId, setProjectId] = useState(fallbackProject);
  const [envs, setEnvs] = useState<Environment[]>([]);
  const [environmentId, setEnvironmentId] = useState<string | null>(null);
  const [projectMode, setProjectMode] = useState<'editor' | 'ai'>('editor');
  const [mode, setMode] = useState<'editor' | 'ai' | null>(null);
  // Your pick, or null: a new item starts from Settings › Work and queue's defaults.
  const [runPick, setRunMode] = useState<'normal' | 'fast' | null>(null);
  const [decidePick, setDecideMode] = useState<'ask' | 'auto' | null>(null);
  const [howDefaults, setHowDefaults] = useState<{ run: 'normal' | 'fast'; decide: 'ask' | 'auto' }>({
    run: 'normal',
    decide: 'ask',
  });
  const runMode = runPick ?? howDefaults.run;
  const decideMode = decidePick ?? howDefaults.decide;
  // What its space's agent runs without asking (ADR 0058): your pick, else the project's.
  const [levelPick, setLevelPick] = useState<AutonomyLevel | null>(null);
  const [projectLevel, setProjectLevel] = useState<AutonomyLevel>(DEFAULT_AUTONOMY);
  const autonomy = levelPick ?? projectLevel;
  const { pick: pickLevel, dialog: levelDialog } = useAutonomyPick(setLevelPick);
  const [deps, setDeps] = useState<{ itemId: string; policy: DependencyPolicy }[]>(
    () =>
      item?.blockedBy.map((b) => ({
        itemId: `${item.provider}:${b.key}`,
        policy: 'ready_for_review' as const,
      })) ?? [],
  );
  const [scope, setScope] = useState<'project' | 'all'>('project');
  const [q, setQ] = useState('');
  const [searching, setSearching] = useState(dialog.focus === 'deps');
  const [more, setMore] = useState(brief || dialog.focus === 'instructions');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const depInput = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);

  // Editing: read the queued item as it is.
  useEffect(() => {
    if (dialog.mode !== 'edit' || !dialog.itemId || !window.strukt) return;
    void window.strukt
      .query<QueueRow[]>('queue.list', {})
      .then((list) => {
        const r = list.find((x) => x.id === dialog.itemId);
        if (!r) return;
        setRow(r);
        setTitle(r.title);
        setInstructions(r.instructions);
        setKept((r.attachments ?? []).map((a) => a.name));
        setProjectId(r.projectId);
        setEnvironmentId(r.environmentId);
        setMode(r.mode);
        setRunMode(r.runMode);
        setDecideMode(r.decideMode);
        if (r.autonomy) setLevelPick(r.autonomy);
        setDeps(r.dependsOn);
      })
      .catch(() => {});
  }, [dialog.mode, dialog.itemId]);

  useEffect(() => {
    let live = true;
    void window.strukt
      ?.query<{
        'spaces.defaultMode': 'editor' | 'ai';
        'spaces.runMode'?: 'normal' | 'fast';
        'spaces.decideMode'?: 'ask' | 'auto';
        'spaces.autonomy'?: AutonomyLevel;
      }>('settings.get', { projectId })
      .then((s) => {
        if (!live) return;
        setProjectMode(s['spaces.defaultMode']);
        setProjectLevel(s['spaces.autonomy'] ?? DEFAULT_AUTONOMY);
        setHowDefaults({ run: s['spaces.runMode'] ?? 'normal', decide: s['spaces.decideMode'] ?? 'ask' });
      })
      .catch(() => {});
    void loadEnvironments(projectId).then((list) => {
      if (!live) return;
      setEnvs(list);
      setEnvironmentId((cur) =>
        cur && list.some((e) => e.id === cur)
          ? cur
          : ((list.find((e) => e.useForNew) ?? list[0])?.id ?? null),
      );
    });
    return () => {
      live = false;
    };
  }, [projectId, loadEnvironments]);

  useEffect(() => {
    if (dialog.focus === 'deps') depInput.current?.focus();
    if (dialog.focus === 'instructions') textRef.current?.focus();
  }, [dialog.focus]);

  const project = projects.find((p) => p.id === projectId);
  const env = envs.find((e) => e.id === environmentId);
  const repoOf = (id: string | null) =>
    projects.find((p) => p.id === id)?.repoPath ?? projects.find((p) => p.id === id)?.sub;
  const sameRepo = (id: string | null) => scope === 'all' || repoOf(id) === repoOf(projectId);

  const candidates = useMemo<Candidate[]>(() => {
    const self = new Set([item?.id, item?.queueItemId, item?.workItemId, dialog.itemId].filter(Boolean));
    const fromBoard = (board?.cards ?? [])
      .filter(
        (c) =>
          c.column !== 'done' &&
          !self.has(c.id) &&
          !self.has(c.queueItemId ?? '') &&
          !self.has(c.workItemId ?? ''),
      )
      .map((c) => ({
        ref: c.workItemId ?? c.queueItemId ?? c.spaceId ?? c.id,
        key: c.key,
        title: c.title,
        provider: c.provider,
        projectId: c.projectId,
        state: c.column === 'next' ? 'Up next' : c.status,
      }));
    // A space already on the board as its ticket's card is listed once, as that card.
    const seen = new Set([
      ...fromBoard.map((c) => c.ref),
      ...(board?.cards ?? []).map((c) => c.spaceId).filter(Boolean),
    ]);
    const fromSpaces = spaces
      .filter((s) => s.status !== 'done' && !seen.has(s.id))
      .map((s) => ({
        ref: s.id,
        key: s.ticket ?? null,
        title: s.title,
        provider: null,
        projectId: s.projectId,
        state: STATUS_LABEL[s.status],
      }));
    return [...fromBoard, ...fromSpaces];
  }, [board, spaces, item, dialog.itemId]);
  const found = candidates
    .filter((c) => sameRepo(c.projectId) && !deps.some((d) => d.itemId === c.ref))
    .filter((c) => !q.trim() || `${c.key ?? ''} ${c.title}`.toLowerCase().includes(q.trim().toLowerCase()))
    .slice(0, 6);
  const refOf = (id: string): Candidate =>
    candidates.find((c) => c.ref === id) ?? {
      ref: id,
      key: id.includes(':') ? id.split(':')[1]! : null,
      title: id,
      provider: id.includes(':') ? id.split(':')[0]! : null,
      projectId: null,
      state: '',
    };
  const first = deps[0] ? refOf(deps[0].itemId) : null;

  const canSave = Boolean(projectId) && (!brief || title.trim()) && !busy;
  async function save(startOption: 'start' | 'set_up_and_wait') {
    if (!canSave) return;
    setBusy(true);
    setError(undefined);
    const options = {
      ...(environmentId ? { environmentId } : {}),
      instructions,
      runMode,
      decideMode,
      autonomy,
      startOption,
      ...(mode ? { mode } : {}),
      dependsOn: deps,
    };
    const label = brief ? title.trim() || 'Brief' : (item?.key ?? title);
    const where = `${project?.name ?? ''}, ${env?.name ?? 'Main'}, opens in ${(mode ?? projectMode) === 'ai' ? 'AI' : 'Editor'} mode`;
    const toast = `${label} ${startOption === 'set_up_and_wait' ? 'will be set up and wait for you' : 'added to Up next'}: ${where}`;
    try {
      let itemId = dialog.mode === 'edit' ? dialog.itemId : undefined;
      if (dialog.mode === 'edit' && dialog.itemId) {
        await act(
          'queue.update',
          {
            itemId: dialog.itemId,
            ...(brief ? { title: title.trim() } : {}),
            projectId,
            environmentId,
            instructions,
            runMode,
            decideMode,
            autonomy,
            startOption,
            mode,
            dependsOn: deps,
          },
          `${label} changed`,
        );
      } else if (brief) {
        itemId = (
          await act<{ id: string }>('queue.addBrief', { title: title.trim(), projectId, ...options }, toast)
        ).id;
      } else if (dialog.workItemId) {
        await act('queue.addItem', { workItemId: dialog.workItemId, projectId, ...options }, toast);
      }
      if (brief && itemId) {
        for (const name of dropped) await act('queue.detach', { itemId, name });
        for (const file of added)
          await act('queue.attach', { itemId, name: file.name, data: await base64Of(file) });
      }
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  const choice = <T extends string>(
    value: T,
    current: T | null,
    set: (v: T) => void,
    icon: ReactNode,
    name: ReactNode,
    hint: string,
  ) => (
    <button
      type="button"
      role="radio"
      aria-checked={value === current}
      className={w.mcard}
      onClick={() => set(value)}
    >
      {icon}
      <span>
        <b>{name}</b>
        <small>{hint}</small>
      </span>
    </button>
  );
  const radio = <span className={w.radio} aria-hidden="true" />;

  const head = brief ? (
    <>
      <div className={w.headRow}>
        <span className={w.brtag}>Brief</span>
        <input
          className={w.brtitle}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="What should be built?"
          aria-label="Brief title"
          autoFocus={!dialog.focus}
        />
      </div>
      <p>
        No ticket needed. It starts as a space with these instructions as its first prompt, in queue order
        when memory and slots allow.
      </p>
    </>
  ) : (
    <>
      <div className={w.headRow}>
        <ProviderIcon provider={item?.provider ?? row?.workItem?.provider ?? null} />
        <span className={w.key}>{item?.key ?? row?.workItem?.key ?? 'No ticket'}</span>
        <h2>{item?.title ?? row?.title ?? ''}</h2>
      </div>
      {item ? <ItemFields item={item} /> : null}
      <p>Add to Up next. It starts in queue order when memory and slots allow.</p>
    </>
  );

  const instructionsField = (
    <div className={w.brbody}>
      <Label>Instructions{brief ? '' : ' (first message)'}</Label>
      <PromptField
        ref={textRef}
        value={instructions}
        onChange={(e) => setInstructions(e.target.value)}
        placeholder={
          brief
            ? "Describe the change, the constraints and how you'll know it's done. Markdown works."
            : 'e.g. reuse the CSV helper from the core package'
        }
        aria-label="Instructions"
      />
      {brief ? (
        <>
          <div className={w.brfiles} aria-label="Attachments">
            {kept.map((name) => (
              <span key={`k:${name}`} className={w.brfile}>
                <Paperclip aria-hidden="true" />
                <span>{name}</span>
                <button
                  type="button"
                  aria-label={`Remove ${name}`}
                  onClick={() => {
                    setKept((k) => k.filter((x) => x !== name));
                    setDropped((d) => [...d, name]);
                  }}
                >
                  <X aria-hidden="true" />
                </button>
              </span>
            ))}
            {added.map((file, i) => (
              <span key={`a:${i}:${file.name}`} className={w.brfile}>
                <Paperclip aria-hidden="true" />
                <span>{file.name}</span>
                <button
                  type="button"
                  aria-label={`Remove ${file.name}`}
                  onClick={() => setAdded((a) => a.filter((x) => x !== file))}
                >
                  <X aria-hidden="true" />
                </button>
              </span>
            ))}
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              aria-hidden
              tabIndex={-1}
              onChange={(e) => {
                const files = [...(e.target.files ?? [])].filter((f) => f.size <= 20 * 1024 * 1024);
                e.target.value = '';
                setAdded((a) => [...a, ...files]);
              }}
            />
            <Button size="sm" variant="ghost" icon={<Paperclip />} onClick={() => fileInput.current?.click()}>
              Attach files
            </Button>
          </div>
          <div className={w.brhint}>
            <Sparkles aria-hidden="true" /> Markdown works. Files go into the space&apos;s notes when it
            starts. A ticket can be linked later from the space.
          </div>
        </>
      ) : null}
    </div>
  );

  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : close())}
      title={dialog.mode === 'edit' ? 'Change a queued item' : 'Add to Up next'}
      bare
      width={760}
    >
      <div className={w.dlg}>
        <div className={w.dlgHead}>{head}</div>
        <div className={w.dlgBody}>
          {brief ? instructionsField : null}
          <div className={w.grid2}>
            <div className={w.field}>
              <Label>Project</Label>
              <Menu
                width={340}
                trigger={
                  <button type="button" className={w.ddbtn} aria-label="Project">
                    {project ? <ProjectAvatar project={project} size={28} /> : null}
                    <span className={w.ddv}>
                      <b>{project?.name ?? 'Pick a project'}</b>
                      <small>{project?.sub}</small>
                    </span>
                    <ChevronDown />
                  </button>
                }
                items={projects.map((p) => ({
                  label: p.name,
                  description: p.sub,
                  icon: <ProjectAvatar project={p} size={24} />,
                  current: p.id === projectId,
                  ...(item?.projectId === p.id
                    ? { trailing: <span className={w.sugtag}>suggested</span> }
                    : {}),
                  onSelect: () => setProjectId(p.id),
                }))}
              />
            </div>
            <div className={w.field}>
              <Label>Environment</Label>
              <Menu
                width={340}
                trigger={
                  <button type="button" className={w.ddbtn} aria-label="Environment">
                    <span className={`${w.envdot} ${env?.longLived ? w.envLong : ''}`} aria-hidden="true" />
                    <span className={w.ddv}>
                      <b>{env?.name ?? 'Main'}</b>
                      <small>
                        base <code>{env?.baseBranch ?? project?.defaultBranch ?? 'main'}</code>
                      </small>
                    </span>
                    <ChevronDown />
                  </button>
                }
                items={envs.map((e) => ({
                  label: e.name,
                  description: `base ${e.baseBranch}`,
                  icon: <span className={`${w.envdot} ${e.longLived ? w.envLong : ''}`} />,
                  current: e.id === environmentId,
                  ...(e.useForNew ? { trailing: <span className={w.sugtag}>default for new</span> } : {}),
                  onSelect: () => setEnvironmentId(e.id),
                }))}
              />
            </div>
          </div>
          {!brief && item ? (
            <div className={w.why}>
              <Sparkles aria-hidden="true" />
              {item.projectId === projectId
                ? 'Suggested from its key prefix and matching words.'
                : `You picked ${project?.name ?? 'a project'}.`}{' '}
              Branches from{' '}
              <code>
                {first && deps[0]!.policy !== 'merged'
                  ? (first.key ?? first.title)
                  : (env?.baseBranch ?? 'main')}
              </code>
              .
            </div>
          ) : null}
          <div className={w.field}>
            <Label>Opens in</Label>
            <div className={w.mcards} role="radiogroup" aria-label="Opens in">
              {choice(
                'editor',
                mode ?? projectMode,
                setMode,
                <Code />,
                <>
                  Editor{projectMode === 'editor' ? <span className={w.sugtag}>project default</span> : null}
                </>,
                'Code first, AI beside it.',
              )}
              {choice(
                'ai',
                mode ?? projectMode,
                setMode,
                <Sparkles />,
                <>AI{projectMode === 'ai' ? <span className={w.sugtag}>project default</span> : null}</>,
                'Conversation first, diffs on demand.',
              )}
            </div>
          </div>
          <div className={w.grid2}>
            <div className={w.field}>
              <Label>How</Label>
              <div className={`${w.mcards} ${w.mcardsCol}`} role="radiogroup" aria-label="How">
                {choice(
                  'normal',
                  runMode,
                  setRunMode,
                  radio,
                  'Normal',
                  'Plan, implement, review, PR, verify.',
                )}
                {choice(
                  'fast',
                  runMode,
                  setRunMode,
                  radio,
                  '⚡ Fast',
                  'Fix and open the PR. Choose checks at hand-off.',
                )}
              </div>
            </div>
            <div className={w.field}>
              <Label>Decisions</Label>
              <div className={`${w.mcards} ${w.mcardsCol}`} role="radiogroup" aria-label="Decisions">
                {choice('ask', decideMode, setDecideMode, radio, 'Ask me', 'Questions come to Needs you.')}
                {choice(
                  'auto',
                  decideMode,
                  setDecideMode,
                  radio,
                  'Decide for me',
                  'Routine questions take the recommendation. Never publish, delete, merge or logins.',
                )}
              </div>
            </div>
          </div>
          <div className={w.field}>
            <Label>Approvals</Label>
            <div className={`${w.mcards} ${w.mcardsCol}`} role="radiogroup" aria-label="Approvals">
              {AUTONOMY_LEVELS.map((level) => (
                <Fragment key={level}>
                  {choice(
                    level,
                    autonomy,
                    pickLevel,
                    AUTONOMY_ICON[level](16),
                    <>
                      {AUTONOMY_LABEL[level]}
                      {projectLevel === level ? <span className={w.sugtag}>project default</span> : null}
                    </>,
                    AUTONOMY_HINT[level],
                  )}
                </Fragment>
              ))}
            </div>
            {levelDialog}
          </div>
          <div>
            <div className={w.depHead}>
              <Label>Depends on</Label>
              <small>
                {deps.length ? `${deps.length}, waits without using a slot` : 'Starts as soon as it can'}
              </small>
              <Segmented
                label="Search in"
                value={scope}
                onChange={setScope}
                options={[
                  { value: 'project', label: project?.repo ?? project?.name ?? 'This repo' },
                  { value: 'all', label: 'All projects' },
                ]}
              />
            </div>
            <div className={w.deps}>
              {deps.map((d, i) => {
                const r = refOf(d.itemId);
                return (
                  <div key={d.itemId} className={w.deprow}>
                    <ProviderIcon provider={r.provider} />
                    <span className={w.key}>{r.key ?? 'space'}</span>
                    <span className={w.dtitle}>{r.title}</span>
                    <span className={w.dstate}>{r.state}</span>
                    <Menu
                      align="end"
                      width={300}
                      trigger={
                        <Button size="sm" variant="ghost">
                          Start when {WHEN_LABEL[d.policy]}
                        </Button>
                      }
                      items={(Object.keys(WHEN_LABEL) as DependencyPolicy[]).map((p) => ({
                        label: WHEN_LABEL[p][0]!.toUpperCase() + WHEN_LABEL[p].slice(1),
                        description: WHEN_HINT[p],
                        current: p === d.policy,
                        onSelect: () => setDeps(deps.map((x, j) => (j === i ? { ...x, policy: p } : x))),
                      }))}
                    />
                    <button
                      type="button"
                      className={w.more}
                      aria-label={`Remove ${r.key ?? r.title}`}
                      onClick={() => setDeps(deps.filter((_, j) => j !== i))}
                    >
                      <X size={14} />
                    </button>
                  </div>
                );
              })}
              <label className={w.depsearch}>
                <Search aria-hidden="true" />
                <input
                  ref={depInput}
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  onFocus={() => setSearching(true)}
                  placeholder="Search spaces and tickets to depend on"
                  aria-label="Search spaces and tickets to depend on"
                  autoComplete="off"
                />
              </label>
              {searching ? (
                <div className={w.depres} role="listbox" aria-label="Matches">
                  {found.map((c) => (
                    <button
                      key={c.ref}
                      type="button"
                      role="option"
                      aria-selected={false}
                      className={w.depopt}
                      onClick={() => {
                        setDeps([...deps, { itemId: c.ref, policy: 'ready_for_review' }]);
                        setQ('');
                        setSearching(false);
                      }}
                    >
                      <ProviderIcon provider={c.provider} />
                      <span className={w.key}>{c.key ?? 'space'}</span>
                      <span className={w.dtitle}>{c.title}</span>
                      <span className={w.dstate}>{c.state}</span>
                    </button>
                  ))}
                  {found.length ? null : <div className={w.depnone}>Nothing matches. Try All projects.</div>}
                </div>
              ) : null}
            </div>
            {first ? (
              <div className={w.why} style={{ marginTop: 8 }}>
                <GitBranch aria-hidden="true" /> Stacked on <b>{first.key ?? first.title}</b>
                {deps.length > 1 ? ' and the others are merged in' : ''}. When it merges, this PR retargets to{' '}
                <code>{env?.baseBranch ?? 'main'}</code>.
              </div>
            ) : null}
          </div>
          {brief ? null : (
            <div>
              <button type="button" className={w.more} onClick={() => setMore(!more)} aria-expanded={more}>
                {more ? '▾' : '▸'} Instructions
              </button>
              {more ? <div style={{ marginTop: 10 }}>{instructionsField}</div> : null}
            </div>
          )}
          {error ? (
            <div className={w.error} role="alert" style={{ margin: 0 }}>
              {error}
            </div>
          ) : null}
        </div>
        <div className={w.dlgFoot}>
          <span className={w.footNote}>
            <MemoryStick aria-hidden="true" />{' '}
            {(item?.estimate ?? 0) >= 5 ? `2 slots (estimate ${item!.estimate})` : '1 slot'}
          </span>
          <Button onClick={close}>Cancel</Button>
          <Button disabled={!canSave} onClick={() => void save('set_up_and_wait')}>
            Set up and wait
          </Button>
          <Button
            variant="primary"
            icon={dialog.mode === 'edit' ? undefined : <Plus />}
            disabled={!canSave}
            loading={busy}
            onClick={() => void save('start')}
          >
            {dialog.mode === 'edit' ? 'Save' : 'Add to Up next'}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
