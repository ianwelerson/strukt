// The engine's building blocks in Strukt's look, shared by the sidebar panel and the full board:
// a space's state, its phases with what each does, the card for what waits on you, the queue with
// its brief form, where phases come from, and following the workspace in focus.
import { useEffect, useState, type ReactNode } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Pause,
  Play,
  Plus,
  Settings2,
  Shuffle,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import {
  Button,
  CardActions,
  Dialog,
  IconButton,
  InboxCard,
  Input,
  Panel,
  PanelRow,
  PhaseProgress,
  PhaseTicks,
  Pill,
  QueueNumber,
  RowText,
  Segmented,
  Textarea,
  Toggle,
  Tooltip,
  type PhaseState,
  type TickState,
  type Tone,
} from '@strukt/ui-kit';
import { REQUIREMENT_HINT, PHASE_SUMMARY, phaseKindOf, type RequirementId } from '@strukt/shared/browser';
import type {
  BoardView,
  DependsOn,
  NeedsYou,
  QueueRow,
  SpaceAction,
  SpaceView,
  WorkflowDetail,
} from '../protocol';
import { guessSize } from '@strukt/core/queue/estimate';
import { TrackersPanel } from './trackers';
import { TriggersPanel } from './triggers';
import { DependsEditor, ItemSettings, PlanSteps, SizePill, SizeSelect, WaitLines, targetsOf } from './queue';
import { ago, orca } from './kit';

export type Workflow = { id: string; name: string; fromRepo: boolean };

export const ACTION: Record<SpaceAction, { label: string; help: string }> = {
  approve_plan: {
    label: 'Approve the plan',
    help: 'The agent wrote its plan. Approving moves the workspace on and the agent starts building.',
  },
  finish_phase: {
    label: 'Finish this phase',
    help: 'This phase ends when you say so. The workspace moves on once its requirements pass.',
  },
  run_checks: { label: 'Run the checks', help: 'Runs the project’s checks command on the exact commit.' },
  approve_one_commit: {
    label: 'Keep several commits',
    help: 'Lets the branch keep its commits instead of one.',
  },
  open_workspace: {
    label: 'Open the workspace',
    help: 'Opens the workspace in Orca, where its agent waits for you. Orca lets Strukt write to an agent only in the workspace you have open, so a step Strukt still has to give it goes then.',
  },
  run_review: {
    label: 'Run the review',
    help: 'Starts the review agent again: a second agent in this workspace that only reads the branch and lists what to fix.',
  },
  dismiss_findings: {
    label: 'Ship with the findings',
    help: 'The review passes with its findings still open. Use it when they don’t need fixing before the PR.',
  },
  run_preview: {
    label: 'Check the preview',
    help: 'Starts the preview agent again: it opens the preview at each screen size in Orca’s browser and takes screenshots.',
  },
  no_visual_change: {
    label: 'No visual change',
    help: 'This commit changes nothing you can see, so the preview check, visual match and evidence pass for it.',
  },
  approve_visual: {
    label: 'The difference is intended',
    help: 'The preview looks different from the design on purpose. The visual match passes for this commit.',
  },
  confirm_evidence: {
    label: 'I added the screenshots',
    help: 'GitHub takes images only through its page. Drag the screenshots into the PR description, then confirm here.',
  },
  open_check: {
    label: 'Open the check',
    help: 'Shows the check agent’s terminal, where it asks you something.',
  },
  agent_opens_pr: {
    label: 'Have the agent open it',
    help: 'Asks the workspace’s agent to push the branch and open a draft PR with a summary and How to test.',
  },
  post_wrap_up: {
    label: 'Post the note',
    help: 'Comments on the ticket with the draft PR’s link and a few sentences from its description.',
  },
};
export const PRIMARY: SpaceAction[] = [
  'approve_plan',
  'finish_phase',
  'open_workspace',
  'agent_opens_pr',
  'post_wrap_up',
  'open_check',
];

/** A space's state, the way the panel names and colors it. */
export type State =
  'plan' | 'question' | 'confirm' | 'requirement' | 'memory' | 'phase' | 'working' | 'idle' | 'notstarted';
export const STATE: Record<State, { label: string; tone: Tone }> = {
  plan: { label: 'Plan to approve', tone: 'yellow' },
  question: { label: 'Question', tone: 'yellow' },
  confirm: { label: 'A bot asks', tone: 'yellow' },
  requirement: { label: 'Requirement', tone: 'red' },
  memory: { label: 'Memory', tone: 'red' },
  phase: { label: 'Your step', tone: 'yellow' },
  working: { label: 'Working', tone: 'blue' },
  idle: { label: 'Idle', tone: 'muted' },
  notstarted: { label: 'Not started', tone: 'muted' },
};

export const stateOf = (s: SpaceView, needs: NeedsYou[]): State => {
  const n = needs.find((x) => x.workspaceId === s.workspaceId);
  if (n) return n.kind === 'approve_plan' ? 'plan' : n.kind;
  if (s.actions.includes('approve_plan')) return 'plan';
  if (s.actions.includes('finish_phase')) return 'phase';
  if (s.requirements.some((g) => g.status === 'failed' || g.status === 'waiting')) return 'requirement';
  if (s.agentState === 'waiting' || s.agentState === 'blocked') return 'question';
  return s.agentState === 'working' ? 'working' : s.agentState ? 'idle' : 'notstarted';
};
export const waits = (st: State) => st !== 'working' && st !== 'idle' && st !== 'notstarted';

/** The phases as Strukt's kit draws them. */
export const phaseStates = (s: SpaceView, state: State): { name: string; status: PhaseState }[] =>
  s.phases.map((p) => ({
    name: p.name,
    status: p.status === 'current' ? (waits(state) ? 'hold' : 'current') : p.status,
  }));
export const ticksOf = (s: SpaceView, state: State): TickState[] =>
  s.phases
    .filter((p) => p.status !== 'skipped')
    .map((p) =>
      p.status === 'done'
        ? 'done'
        : p.status === 'current'
          ? state === 'requirement'
            ? 'fail'
            : waits(state)
              ? 'now'
              : 'run'
          : 'todo',
    );

/** Every phase of a space, what it does and what must pass, for a tooltip. */
export function PhasesTip({ s }: { s: SpaceView }) {
  return (
    <div className="sk-tip">
      <b>{s.workflow ? `${s.workflow.name}` : 'Phases'}</b>
      <ol>
        {s.phases.map((p) => (
          <li key={p.id} className={p.status}>
            <span>{p.name}</span>
            {p.status === 'current' ? <em>now</em> : p.status === 'skipped' ? <em>skipped in Fast</em> : null}
            <small>{p.what ?? PHASE_SUMMARY[phaseKindOf(p.name)]}</small>
            {p.requirements?.length ? (
              <small>{`Must pass: ${p.requirements.map((g) => g.replace(/_/g, ' ')).join(', ')}`}</small>
            ) : null}
          </li>
        ))}
      </ol>
      <small>Phases come from the workflow. Change them in Workflows and phases.</small>
    </div>
  );
}

export function SpacePhases({ s, state, big = false }: { s: SpaceView; state: State; big?: boolean }) {
  if (!s.phases.length) return null;
  return (
    <Tooltip content={<PhasesTip s={s} />} side="bottom">
      <span className="sk-phases" tabIndex={0}>
        {big ? (
          <PhaseProgress phases={phaseStates(s, state)} variant="stepper" />
        ) : (
          <PhaseTicks steps={ticksOf(s, state)} />
        )}
      </span>
    </Tooltip>
  );
}

/** What the panel and the board show, worked out once from the board view. */
export function buildModel(view: BoardView) {
  const projectName = new Map([
    ...view.queue.map((q) => [q.projectId, q.projectName] as const),
    ...view.projects.map((p) => [p.id, p.name] as const),
  ]);
  const rows = view.spaces.map((s) => ({
    s,
    state: stateOf(s, view.needsYou),
    need: view.needsYou.find((n) => n.workspaceId === s.workspaceId),
  }));
  const shown = new Set(view.spaces.map((s) => s.workspaceId));
  const loose = view.needsYou.filter(
    (n) => n.kind === 'question' || n.kind === 'memory' || !shown.has(n.workspaceId),
  );
  const todo = [
    ...rows.filter((r) => waits(r.state)).sort((a, b) => (a.need?.at ?? Infinity) - (b.need?.at ?? Infinity)),
    ...loose.map((n) => ({
      s: null as SpaceView | null,
      state: (n.kind === 'approve_plan' ? 'plan' : n.kind) as State,
      need: n as NeedsYou | undefined,
    })),
  ];
  // Every Orca workspace by project: the ones Strukt follows, then the others.
  const ids = [
    ...new Set([...rows.map((r) => r.s.projectId ?? ''), ...view.unfollowed.map((w) => w.projectId ?? '')]),
  ];
  const projects = ids.map((pid) => {
    const list = rows.filter((r) => (r.s.projectId ?? '') === pid);
    const others = view.unfollowed.filter((w) => (w.projectId ?? '') === pid);
    const any = list[0]?.s.path ?? others[0]?.path ?? '';
    return {
      id: pid,
      name: projectName.get(pid) ?? (any.split('/').at(-1) || 'Project'),
      rows: list,
      others,
      waiting: list.filter((r) => waits(r.state)).length,
      count: list.length + others.length,
    };
  });
  // Agents working in workspaces Strukt doesn't follow (started straight in Orca).
  const othersWorking = view.unfollowed.filter((w) => w.agentState === 'working');
  return {
    projectName,
    rows,
    todo,
    projects,
    working: rows.filter((r) => r.state === 'working'),
    othersWorking,
    idle: rows.filter((r) => r.state === 'idle'),
    queued: view.queue.filter((q) => q.status !== 'started').length,
    projectOf: (s: SpaceView | null) => (s?.projectId ? (projectName.get(s.projectId) ?? '') : ''),
  };
}
export type Model = ReturnType<typeof buildModel>;

export const line = (...parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(', ');

// ---------------------------------------------------------------------------------- Now

export function WaitingCard({
  s,
  state,
  need,
  project,
  onAct,
  onOpen,
  onAnswer,
}: {
  s: SpaceView | null;
  state: State;
  need?: NeedsYou;
  project: string;
  onAct: (a: SpaceAction) => void;
  onOpen: () => void;
  onAnswer: (text: string) => void;
}) {
  const [answer, setAnswer] = useState('');
  const failed = s?.requirements.filter((g) => g.status === 'failed' || g.status === 'waiting') ?? [];
  return (
    <InboxCard
      tone={state === 'requirement' || state === 'memory' ? 'confirm' : 'question'}
      label={line(STATE[state].label, need ? ago(need.at) : null)}
      title={
        <button className="sk-link" onClick={onOpen} title="Show this workspace">
          {s?.title ?? need?.title ?? 'A workspace'}
        </button>
      }
    >
      <div className="sk-card-meta">{line(project, s?.branch)}</div>
      {s ? <SpacePhases s={s} state={state} big /> : null}
      <p className="sk-card-body">{need?.body ?? s?.next}</p>
      {failed.length ? (
        <div className="sk-pills">
          {failed.map((g) => (
            <Tooltip
              key={g.requirement}
              content={line(
                REQUIREMENT_HINT[g.requirement as RequirementId],
                g.reason ? `Now: ${g.reason}` : null,
              )}
            >
              <span tabIndex={0}>
                <Pill tone="red" dot>
                  {g.label}
                </Pill>
              </span>
            </Tooltip>
          ))}
        </div>
      ) : null}
      {need?.kind === 'confirm' ? (
        <CardActions>
          <Button size="sm" variant="ghost" onClick={() => onAnswer('no')}>
            Not now
          </Button>
          <Button size="sm" variant="primary" onClick={() => onAnswer('yes')}>
            Do it
          </Button>
        </CardActions>
      ) : need?.kind === 'question' ? (
        <CardActions>
          <Input
            value={answer}
            placeholder="Your answer"
            onChange={(e) => setAnswer(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && answer.trim() && onAnswer(answer)}
          />
          <Button size="sm" variant="primary" disabled={!answer.trim()} onClick={() => onAnswer(answer)}>
            Send
          </Button>
        </CardActions>
      ) : s?.actions.length ? (
        <CardActions>
          {s.actions.map((a) => (
            <Tooltip key={a} content={ACTION[a].help}>
              <Button
                size="sm"
                variant={PRIMARY.includes(a) ? 'primary' : 'default'}
                onClick={() => onAct(a)}
              >
                {ACTION[a].label}
              </Button>
            </Tooltip>
          ))}
        </CardActions>
      ) : null}
    </InboxCard>
  );
}

// -------- Queued

export function BriefForm({ view, onDone }: { view: BoardView; onDone: () => void }) {
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [d, setD] = useState({
    title: '',
    body: '',
    projectId: '',
    workflowId: '',
    agent: 'claude',
    wait: false,
  });
  const [deps, setDeps] = useState<DependsOn[]>([]);
  const [size, setSize] = useState<number | null>(null);
  const guess = guessSize(d.title, d.body);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void (async () => {
      const [ps, cur] = await Promise.all([
        orca.plugin.request('queue.projects'),
        orca.plugin.request('space.current'),
      ]);
      setProjects(ps);
      const pid =
        cur.space?.projectId && ps.some((p) => p.id === cur.space?.projectId)
          ? cur.space.projectId
          : (ps[0]?.id ?? '');
      setD((x) => ({ ...x, projectId: pid }));
    })();
  }, []);
  useEffect(() => {
    if (!d.projectId) return;
    void orca.plugin.request('space.workflows', { projectId: d.projectId }).then((w) => {
      setWorkflows(w.workflows);
      setD((x) =>
        w.workflows.some((y) => y.id === x.workflowId)
          ? x
          : { ...x, workflowId: w.projectDefault ?? 'ship-draft-pr' },
      );
    });
  }, [d.projectId]);
  const add = async () => {
    try {
      await orca.plugin.request('queue.addBrief', {
        title: d.title.trim(),
        projectId: d.projectId,
        instructions: d.body,
        agent: d.agent,
        startOption: d.wait ? 'set_up_and_wait' : 'start',
        runMode: 'normal',
        workflowId: d.workflowId,
        estimate: size,
        dependsOn: deps,
      });
      onDone();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const sel = (
    label: string,
    value: string,
    set: (v: string) => void,
    options: { value: string; label: string }[],
    help?: ReactNode,
  ) => (
    <label className="sk-label">
      <span>
        {label}
        {help}
      </span>
      <select className="sk-select" value={value} onChange={(e) => set(e.target.value)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <Panel
      title="New brief"
      right={<IconButton size="sm" label="Close" icon={<X size={14} />} onClick={onDone} />}
    >
      <div className="sk-form">
        <label className="sk-label">
          Title
          <Input
            autoFocus
            value={d.title}
            placeholder="Fix the flaky upload test"
            onChange={(e) => setD({ ...d, title: e.target.value })}
          />
        </label>
        <label className="sk-label">
          Instructions
          <Textarea
            rows={3}
            value={d.body}
            placeholder="What the agent starts from, in Markdown"
            onChange={(e) => setD({ ...d, body: e.target.value })}
          />
        </label>
        <div className="sk-form-row">
          {sel(
            'Project',
            d.projectId,
            (v) => setD({ ...d, projectId: v }),
            projects.map((p) => ({ value: p.id, label: p.name })),
          )}
          {sel(
            'Workflow',
            d.workflowId,
            (v) => setD({ ...d, workflowId: v }),
            workflows.map((w) => ({ value: w.id, label: w.fromRepo ? `${w.name} (repo)` : w.name })),
            <WorkflowHelp />,
          )}
        </div>
        <div className="sk-form-row">
          {sel('Agent', d.agent, (v) => setD({ ...d, agent: v }), [
            { value: 'claude', label: 'Claude Code' },
            { value: 'codex', label: 'Codex' },
            { value: 'none', label: 'None, set up only' },
          ])}
          <SizeSelect value={size} guess={guess.estimate} onChange={setSize} />
        </div>
        {size === null && d.title.trim() ? (
          <p className="sk-note">{`${guess.why}${guess.estimate >= 5 ? ' Large takes two work slots.' : ''}`}</p>
        ) : null}
        <div className="sk-label">
          Starts after
          <DependsEditor value={deps} onChange={setDeps} targets={targetsOf(view)} />
        </div>
        <div className="sk-checks">
          <Tooltip content="Makes the workspace. You start the agent yourself">
            <span>
              <Toggle checked={d.wait} onChange={(v) => setD({ ...d, wait: v })} label="Set up only" />
            </span>
          </Tooltip>
        </div>
        {error ? <p className="sk-err">{error}</p> : null}
        <div className="sk-actions end">
          <Button size="sm" variant="ghost" onClick={onDone}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={!d.title.trim() || !d.projectId}
            onClick={() => void add()}
          >
            Add to the queue
          </Button>
        </div>
      </div>
    </Panel>
  );
}

export function WorkflowHelp() {
  return (
    <Tooltip content="The workflow sets the phases the workspace goes through. Define your own in Workflows and phases.">
      <span className="sk-help" tabIndex={0}>
        ?
      </span>
    </Tooltip>
  );
}

export function QueueTab({
  view,
  reload,
  wide = false,
}: {
  view: BoardView;
  reload: () => Promise<void>;
  wide?: boolean;
}) {
  const [adding, setAdding] = useState(wide);
  const [removing, setRemoving] = useState<string | null>(null);
  const [editing, setEditing] = useState<QueueRow | null>(null);
  const [as, setAs] = useState<'list' | 'steps'>('list');
  const queued = view.queue.filter((q) => q.status !== 'started');
  const started = view.queue.filter((q) => q.status === 'started');
  const act = (p: Promise<unknown>) => void p.then(reload).catch(() => undefined);
  const form = adding ? (
    <BriefForm
      view={view}
      onDone={() => {
        setAdding(wide);
        void reload();
      }}
    />
  ) : null;
  return (
    <div className={wide ? 'sk-cols' : 'sk-stack'}>
      {wide ? null : form}
      <div className="sk-stack">
        <Panel
          title="Queued"
          count={queued.length}
          rows
          right={
            <>
              {wide ? (
                <Segmented<'list' | 'steps'>
                  label="Show the queue as"
                  value={as}
                  onChange={setAs}
                  options={[
                    { value: 'list', label: 'In order' },
                    { value: 'steps', label: 'As steps' },
                  ]}
                />
              ) : null}
              <Tooltip
                content={
                  view.paused ? 'Run the queue again' : 'Pause the queue. Running workspaces keep going'
                }
              >
                <IconButton
                  size="sm"
                  label={view.paused ? 'Run the queue' : 'Pause the queue'}
                  icon={view.paused ? <Play size={14} /> : <Pause size={14} />}
                  onClick={() => act(orca.plugin.request('queue.setPaused', { paused: !view.paused }))}
                />
              </Tooltip>
              {wide ? null : (
                <Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={() => setAdding(true)}>
                  New brief
                </Button>
              )}
            </>
          }
          foot={
            <span className="sk-note">
              {view.paused
                ? 'Paused. Nothing new starts.'
                : view.heldBy
                  ? `Waits: ${view.heldBy}`
                  : 'The next brief starts when a work slot is free.'}
            </span>
          }
        >
          {as === 'steps' ? (
            <div className="sk-plan-wrap">
              <PlanSteps view={view} onEdit={setEditing} />
            </div>
          ) : queued.length ? (
            queued.map((r, i) => (
              <PanelRow
                key={r.id}
                className={
                  r.held ? 'sk-paused' : i === 0 && (view.paused || view.heldBy) ? 'sk-held' : undefined
                }
              >
                <QueueNumber n={i + 1} />
                <div className="sk-grow">
                  <RowText title={r.title} meta={r.projectName} />
                  <div className="sk-pills">
                    {r.source ? (
                      <Tooltip content={r.source.url}>
                        <Pill>{r.source.key}</Pill>
                      </Tooltip>
                    ) : null}
                    <SizePill r={r} />
                    {r.held ? (
                      <Pill tone="yellow" dot>
                        Paused, skipped until you resume it
                      </Pill>
                    ) : null}
                    {r.startOption === 'set_up_and_wait' ? <Pill>Set up only</Pill> : null}
                  </div>
                  <WaitLines r={r} />
                </div>
                {removing === r.id ? (
                  <span className="sk-row-actions show">
                    <Button size="sm" variant="ghost" onClick={() => setRemoving(null)}>
                      Keep
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={() =>
                        act(orca.plugin.request('queue.remove', { id: r.id }).then(() => setRemoving(null)))
                      }
                    >
                      Remove
                    </Button>
                  </span>
                ) : (
                  <span className="sk-queue-actions">
                    <span className="sk-row-actions">
                      <IconButton
                        size="sm"
                        label="Start now, even if memory is tight"
                        icon={<Play size={13} />}
                        disabled={r.held}
                        onClick={() => act(orca.plugin.request('queue.startNow', { id: r.id }))}
                      />
                      <IconButton
                        size="sm"
                        label="Move up"
                        icon={<ArrowUp size={13} />}
                        disabled={i === 0}
                        onClick={() => act(orca.plugin.request('queue.move', { id: r.id, toIndex: i - 1 }))}
                      />
                      <IconButton
                        size="sm"
                        label="Move down"
                        icon={<ArrowDown size={13} />}
                        disabled={i === queued.length - 1}
                        onClick={() => act(orca.plugin.request('queue.move', { id: r.id, toIndex: i + 1 }))}
                      />
                    </span>
                    <Tooltip content="Size and what it waits for">
                      <IconButton
                        size="sm"
                        label="Size and what it waits for"
                        icon={<SlidersHorizontal size={13} />}
                        onClick={() => setEditing(r)}
                      />
                    </Tooltip>
                    <Tooltip
                      content={
                        r.held
                          ? 'Resume: the queue can start it again'
                          : 'Pause: the queue skips it until you resume it'
                      }
                    >
                      <IconButton
                        size="sm"
                        label={r.held ? 'Resume' : 'Pause'}
                        icon={r.held ? <Play size={13} /> : <Pause size={13} />}
                        onClick={() => act(orca.plugin.request('queue.setHeld', { id: r.id, held: !r.held }))}
                      />
                    </Tooltip>
                    <Tooltip content="Remove from the queue">
                      <IconButton
                        size="sm"
                        label="Remove from the queue"
                        icon={<Trash2 size={13} />}
                        onClick={() => setRemoving(r.id)}
                      />
                    </Tooltip>
                  </span>
                )}
              </PanelRow>
            ))
          ) : (
            <PanelRow>
              <span className="sk-note">Nothing queued.</span>
            </PanelRow>
          )}
        </Panel>
        {wide ? (
          <TrackersPanel
            onAdded={reload}
            inQueue={view.queue.flatMap((q) => (q.source ? [q.source.key] : []))}
          />
        ) : null}
        {wide ? <TriggersPanel onChanged={reload} /> : null}
        {started.length ? (
          <Panel title="Started from the queue" count={started.length} rows>
            {started.map((r) => (
              <PanelRow key={r.id}>
                <RowText
                  title={r.title}
                  meta={
                    r.workspaceId &&
                    !view.spaces.some((sp) => sp.workspaceId === r.workspaceId) &&
                    !view.unfollowed.some((u) => u.workspaceId === r.workspaceId)
                      ? `${r.projectName}, its workspace was removed`
                      : r.projectName
                  }
                />
              </PanelRow>
            ))}
          </Panel>
        ) : null}
      </div>
      {wide ? <div className="sk-side">{form}</div> : null}
      {editing ? (
        <ItemSettings
          key={editing.id}
          r={editing}
          view={view}
          open
          onClose={() => setEditing(null)}
          onSaved={() => void reload()}
        />
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------- Spaces

/** Where phases come from, said plainly, with the way to define them. */
export function PhasesSource({
  projectId,
  projectName,
  onDefine,
}: {
  projectId: string | null;
  projectName: string | null;
  onDefine?: () => void;
}) {
  const [wf, setWf] = useState<{ workflows: Workflow[]; projectDefault: string | null } | null>(null);
  useEffect(() => {
    void orca.plugin.request('space.workflows', { projectId }).then(setWf);
  }, [projectId]);
  const own = wf?.workflows.filter((w) => w.fromRepo) ?? [];
  const def = wf?.workflows.find((w) => w.id === wf.projectDefault);
  return (
    <Panel
      title="Phases"
      right={
        <Button
          size="sm"
          icon={<Settings2 size={14} />}
          onClick={() =>
            onDefine ? onDefine() : void orca.plugin.request('board.open', { tab: 'workflows' })
          }
        >
          Define phases
        </Button>
      }
    >
      <p className="sk-note">
        A workspace’s phases come from its workflow: plan, implement, review and so on, each with your
        instructions and the requirements that must pass. Use a built-in workflow or define your own.
      </p>
      <div className="sk-facts">
        <div>
          <span>{projectName ? `${projectName} workflows` : 'Workflows'}</span>
          <b>
            {own.length ? `${own.length} in the repo, plus 2 built-in` : '2 built-in, none of your own yet'}
          </b>
        </div>
        <div>
          <span>New workspaces follow</span>
          <b>{def ? def.name : 'No workflow'}</b>
        </div>
        <div>
          <span>Kept in</span>
          <b className="mono">.strukt/workflows/</b>
        </div>
      </div>
    </Panel>
  );
}

/**
 * Moves a followed space to another of its project's workflows. The dialog says up front what
 * happens to its phase: it keeps its place when the new workflow has a phase of the same name.
 */
export function ChangeWorkflow({
  s,
  icon = false,
  onChanged,
}: {
  s: SpaceView;
  icon?: boolean;
  onChanged: (note: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<WorkflowDetail[] | null>(null);
  const [pick, setPick] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setError(null);
    void orca.plugin.request('wf.list', { projectId: s.projectId }).then((r) => {
      const others = r.workflows.filter((w) => w.id !== s.workflow?.id);
      setList(others);
      // Picked for you only when there is one choice, so nothing looks like the current workflow.
      setPick(others.length === 1 ? others[0]!.id : null);
    });
  }, [open]);
  const current = s.phases.find((p) => p.status === 'current');
  const target = list?.find((w) => w.id === pick);
  const keeps =
    target && current
      ? target.phases.some((p) => p.name.trim().toLowerCase() === current.name.trim().toLowerCase())
      : false;
  const outcome = !target
    ? ''
    : !target.phases.length
      ? 'It has no phases: the agent works freely and pushes still wait for the local checks.'
      : keeps
        ? `It stays in ${current!.name}, now with ${target.name}’s instructions and requirements.`
        : `It starts again at ${target.phases[0]!.name}${current ? `, since ${target.name} has no ${current.name} phase` : ''}. The agent is told.`;
  const change = async () => {
    if (!pick) return;
    setBusy(true);
    try {
      const r = await orca.plugin.request('space.changeWorkflow', {
        workspaceId: s.workspaceId,
        workflowId: pick,
      });
      setOpen(false);
      onChanged(`${s.title} now follows ${r.workflow}${r.phase ? `, in ${r.phase}` : ''}.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {icon ? (
        <Tooltip content="Change workflow">
          <IconButton
            size="sm"
            label="Change workflow"
            icon={<Shuffle size={13} />}
            onClick={() => setOpen(true)}
          />
        </Tooltip>
      ) : (
        <Button size="sm" variant="ghost" icon={<Shuffle size={13} />} onClick={() => setOpen(true)}>
          Change workflow
        </Button>
      )}
      <Dialog
        open={open}
        onOpenChange={setOpen}
        width={520}
        title="Change workflow"
        description={`${s.title} follows ${s.workflow?.name ?? 'no workflow'} now${current ? `, in ${current.name}` : ''}. The workflow sets its phases.`}
        footer={
          <>
            <span className="sk-grow-0" />
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!pick} loading={busy} onClick={() => void change()}>
              Change workflow
            </Button>
          </>
        }
      >
        {!list ? (
          <p className="sk-note">Loading the workflows</p>
        ) : !list.length ? (
          <p className="sk-note">This project has no other workflow. Make one in Workflows and phases.</p>
        ) : (
          <div className="sk-choices" role="radiogroup" aria-label="Workflow">
            {list.map((w) => (
              <button
                key={w.id}
                type="button"
                role="radio"
                aria-checked={w.id === pick}
                className={`sk-choice ${w.id === pick ? 'is-on' : ''}`}
                onClick={() => setPick(w.id)}
              >
                <span className="sk-choice-name">
                  {w.name}
                  <Pill tone="muted">{w.builtIn ? 'Built-in' : 'In the repo'}</Pill>
                </span>
                <span className="sk-choice-meta">
                  {w.phases.length ? w.phases.map((p) => p.name).join(', ') : 'No phases'}
                </span>
              </button>
            ))}
          </div>
        )}
        {outcome ? <p className="sk-outcome">{outcome}</p> : null}
        {error ? <p className="sk-err">{error}</p> : null}
      </Dialog>
    </>
  );
}

/** A workspace's options: Large (two work slots) and Fast (skips Plan and Review). They apply now. */
export function WorkspaceOptions({ s, icon = false }: { s: SpaceView; icon?: boolean }) {
  const [open, setOpen] = useState(false);
  const set = (v: { large?: boolean; fast?: boolean }) =>
    void orca.plugin.request('space.setOptions', { workspaceId: s.workspaceId, ...v });
  const trigger = icon ? (
    <Tooltip content="Workspace options">
      <IconButton
        size="sm"
        label="Workspace options"
        icon={<SlidersHorizontal size={13} />}
        onClick={() => setOpen(true)}
      />
    </Tooltip>
  ) : (
    <Button size="sm" variant="ghost" icon={<SlidersHorizontal size={13} />} onClick={() => setOpen(true)}>
      Options
    </Button>
  );
  return (
    <>
      {trigger}
      <Dialog
        open={open}
        onOpenChange={setOpen}
        width={460}
        title="Workspace options"
        description={`${s.title}. These apply from now on, while it runs.`}
        closeLabel="Close"
      >
        <div className="sk-options">
          <label className="sk-option">
            <span>
              <b>Large</b>
              <small>
                Takes two work slots, for work that runs heavy builds or several agents. The queue counts it
                as two.
              </small>
            </span>
            <Toggle checked={s.large} onChange={(v) => set({ large: v })} aria-label="Large" />
          </label>
          <label className="sk-option">
            <span>
              <b>Fast</b>
              <small>Skips the Plan and Review phases still ahead of it. The workflow stays the same.</small>
            </span>
            <Toggle checked={s.fast} onChange={(v) => set({ fast: v })} aria-label="Fast" />
          </label>
        </div>
      </Dialog>
    </>
  );
}

/** Follows a workspace Strukt doesn't follow yet: pick the workflow that sets its phases. */
export function FollowButton({
  w,
  onDone,
}: {
  w: { workspaceId: string; title: string; projectId: string | null };
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [wfs, setWfs] = useState<Workflow[]>([]);
  const [pick, setPick] = useState('');
  useEffect(() => {
    if (!open) return;
    void orca.plugin.request('space.workflows', { projectId: w.projectId }).then((r) => {
      setWfs(r.workflows);
      setPick(r.projectDefault ?? r.workflows.find((x) => x.id !== 'free-form')?.id ?? 'free-form');
    });
  }, [open]);
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        Follow
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        width={460}
        title="Follow with Strukt"
        description={`${w.title} gets phases and requirements from the workflow you pick, and its agent gets each phase’s instructions.`}
        footer={
          <>
            <span className="sk-grow-0" />
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={!pick}
              onClick={() =>
                void orca.plugin
                  .request('space.track', { workspaceId: w.workspaceId, workflowId: pick })
                  .then(() => {
                    setOpen(false);
                    onDone();
                  })
              }
            >
              Follow
            </Button>
          </>
        }
      >
        <div className="sk-choices" role="radiogroup" aria-label="Workflow">
          {wfs.map((x) => (
            <button
              key={x.id}
              type="button"
              role="radio"
              aria-checked={x.id === pick}
              className={`sk-choice ${x.id === pick ? 'is-on' : ''}`}
              onClick={() => setPick(x.id)}
            >
              <span className="sk-choice-name">{x.fromRepo ? `${x.name} (repo)` : x.name}</span>
            </button>
          ))}
        </div>
      </Dialog>
    </>
  );
}

/**
 * Every Orca workspace by project: the ones Strukt follows with their phases, state and actions,
 * and the others with a Follow button. `wide` lays each one out on one line (the board).
 */
export function WorkspacesList({
  model,
  wide = false,
  open,
  act,
  reload,
  onNote,
}: {
  model: Model;
  wide?: boolean;
  open: (workspaceId: string) => void;
  act: (workspaceId: string, action: SpaceAction) => void;
  reload: () => void;
  onNote: (note: string) => void;
}) {
  // Each project's group opens and closes, remembered on this Mac. Closed, its header still says
  // what needs you and what's working.
  const [closed, setClosed] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem('strukt.closedProjects') ?? '[]') as string[]);
    } catch {
      return new Set();
    }
  });
  const save = (next: Set<string>) => {
    setClosed(next);
    try {
      localStorage.setItem('strukt.closedProjects', JSON.stringify([...next]));
    } catch {
      // A private window: not remembered.
    }
  };
  const toggle = (id: string) => {
    const next = new Set(closed);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    save(next);
  };
  const allClosed = model.projects.length > 0 && model.projects.every((p) => closed.has(p.id));
  return (
    <>
      {model.projects.length > 1 ? (
        <div className="sk-groups-bar">
          <button
            className="sk-link"
            onClick={() => save(allClosed ? new Set() : new Set(model.projects.map((p) => p.id)))}
          >
            {allClosed ? 'Expand all' : 'Collapse all'}
          </button>
        </div>
      ) : null}
      {model.projects.map((p) => {
        const isClosed = closed.has(p.id);
        // Closed: each workspace as a dot in its state's color, and how many are in each state.
        const states: { label: string; tone: Tone }[] = [
          ...p.rows.map((r) => STATE[r.state]),
          ...p.others.map((w) =>
            w.agentState === 'working' ? STATE.working : w.agentState ? STATE.idle : STATE.notstarted,
          ),
        ];
        const counts = [...new Map(states.map((x) => [x.label, x])).values()].map((x) => ({
          ...x,
          n: states.filter((y) => y.label === x.label).length,
        }));
        const summary = counts.map((c) => `${c.n} ${c.label.toLowerCase()}`).join(', ');
        return (
          <Panel
            key={p.id}
            className={isClosed ? 'sk-group closed' : 'sk-group'}
            title={
              <button className="sk-group-toggle" aria-expanded={!isClosed} onClick={() => toggle(p.id)}>
                {isClosed ? (
                  <ChevronRight size={14} aria-hidden="true" />
                ) : (
                  <ChevronDown size={14} aria-hidden="true" />
                )}
                {p.name}
              </button>
            }
            count={p.count}
            rows
            right={
              isClosed ? (
                <span className="sk-group-sum" aria-label={summary}>
                  <span className="sk-group-dots" aria-hidden="true">
                    {states.map((x, i) => (
                      <span key={i} className={`sk-dot ${x.tone}`} />
                    ))}
                  </span>
                  <span className="sk-group-text">{summary}</span>
                </span>
              ) : p.waiting ? (
                <Pill tone="yellow" dot>{`${p.waiting} need you`}</Pill>
              ) : null
            }
          >
            {isClosed
              ? null
              : p.rows.map((r) => {
                  const pending = r.s.requirements.filter(
                    (g) => g.status !== 'passed' && g.status !== 'skipped',
                  );
                  const title = (
                    <button className="sk-link" onClick={() => open(r.s.workspaceId)}>
                      {r.s.title}
                    </button>
                  );
                  const meta = line(
                    r.s.branch,
                    r.s.workflow ? `${r.s.workflow.name} workflow` : 'No workflow',
                    r.s.large ? 'Large' : null,
                    r.s.fast ? 'Fast' : null,
                  );
                  if (!wide)
                    return (
                      <PanelRow key={r.s.workspaceId}>
                        <div className="sk-grow">
                          <RowText title={title} meta={meta} />
                        </div>
                        <SpacePhases s={r.s} state={r.state} />
                        <span className="sk-row-actions">
                          <WorkspaceOptions s={r.s} icon />
                          <ChangeWorkflow
                            s={r.s}
                            icon
                            onChanged={(n) => {
                              onNote(n);
                              reload();
                            }}
                          />
                        </span>
                        <Pill tone={STATE[r.state].tone} dot>
                          {STATE[r.state].label}
                        </Pill>
                      </PanelRow>
                    );
                  return (
                    <PanelRow key={r.s.workspaceId}>
                      <div className="sk-space-row">
                        <div className="sk-space-title">
                          <RowText title={title} meta={meta} />
                        </div>
                        <div className="sk-space-phases">
                          <SpacePhases s={r.s} state={r.state} big />
                        </div>
                        <div className="sk-space-next">
                          <div className="sk-space-next-text">{r.s.next}</div>
                          {pending.length ? (
                            <div className="sk-pills">
                              {pending.map((g) => (
                                <Tooltip
                                  key={g.requirement}
                                  content={line(
                                    REQUIREMENT_HINT[g.requirement as RequirementId],
                                    g.reason ? `Now: ${g.reason}` : null,
                                  )}
                                >
                                  <span tabIndex={0}>
                                    <Pill
                                      tone={
                                        g.status === 'failed'
                                          ? 'red'
                                          : g.status === 'running'
                                            ? 'blue'
                                            : g.status === 'waiting'
                                              ? 'yellow'
                                              : 'muted'
                                      }
                                      dot
                                    >
                                      {g.label}
                                    </Pill>
                                  </span>
                                </Tooltip>
                              ))}
                            </div>
                          ) : null}
                        </div>
                        <div className="sk-space-end">
                          <Pill tone={STATE[r.state].tone} dot>
                            {STATE[r.state].label}
                          </Pill>
                          <span className="sk-actions">
                            <WorkspaceOptions s={r.s} />
                            <ChangeWorkflow
                              s={r.s}
                              onChanged={(n) => {
                                onNote(n);
                                reload();
                              }}
                            />
                          </span>
                          {r.s.actions.length ? (
                            <CardActions>
                              {r.s.actions.map((a) => (
                                <Tooltip key={a} content={ACTION[a].help}>
                                  <Button
                                    size="sm"
                                    variant={PRIMARY.includes(a) ? 'primary' : 'default'}
                                    onClick={() => act(r.s.workspaceId, a)}
                                  >
                                    {ACTION[a].label}
                                  </Button>
                                </Tooltip>
                              ))}
                            </CardActions>
                          ) : null}
                        </div>
                      </div>
                    </PanelRow>
                  );
                })}
            {isClosed
              ? null
              : p.others.map((w) => (
                  <PanelRow key={w.workspaceId} className="sk-unfollowed">
                    <div className="sk-grow">
                      <RowText
                        title={
                          <button className="sk-link" onClick={() => open(w.workspaceId)}>
                            {w.title}
                          </button>
                        }
                        meta={line(
                          w.branch,
                          w.kind === 'worktree' ? null : 'main folder',
                          'not followed, no phases',
                        )}
                      />
                    </div>
                    <Tooltip content="Strukt counts its agent for memory and work slots. Follow it to give it phases and requirements.">
                      <span tabIndex={0}>
                        <Pill tone={w.agentState === 'working' ? 'blue' : 'muted'} dot>
                          {w.agentState === 'working' ? 'Working' : w.agentState ? 'Idle' : 'Not started'}
                        </Pill>
                      </span>
                    </Tooltip>
                    <FollowButton w={w} onDone={reload} />
                  </PanelRow>
                ))}
          </Panel>
        );
      })}
    </>
  );
}

export function FollowCard({ reload }: { reload: () => Promise<void> }) {
  const [cur, setCur] = useState<SpaceView | null>(null);
  const [wfs, setWfs] = useState<Workflow[]>([]);
  const [pick, setPick] = useState('');
  useEffect(() => {
    void orca.plugin.request('space.current').then(async (r) => {
      setCur(r.space);
      if (r.space && !r.space.tracked) {
        const w = await orca.plugin.request('space.workflows', { projectId: r.space.projectId });
        setWfs(w.workflows);
        setPick(w.projectDefault ?? w.workflows.find((x) => x.id !== 'free-form')?.id ?? 'free-form');
      }
    });
  }, []);
  if (!cur || cur.tracked) return null;
  return (
    <InboxCard tone="confirm" label="In focus" title={cur.title}>
      <p className="sk-card-body">
        Strukt doesn’t follow this workspace yet. Pick a workflow to give it phases and requirements.
      </p>
      <CardActions>
        <select
          className="sk-select"
          value={pick}
          onChange={(e) => setPick(e.target.value)}
          aria-label="Workflow"
        >
          {wfs.map((w) => (
            <option key={w.id} value={w.id}>
              {w.fromRepo ? `${w.name} (repo)` : w.name}
            </option>
          ))}
        </select>
        <Button
          size="sm"
          variant="primary"
          onClick={() =>
            void orca.plugin
              .request('space.track', { workspaceId: cur.workspaceId, workflowId: pick })
              .then(reload)
          }
        >
          Follow
        </Button>
      </CardActions>
    </InboxCard>
  );
}
