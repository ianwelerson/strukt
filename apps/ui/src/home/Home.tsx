import markUrl from '@strukt/brand/mark.svg?url';
import {
  Button,
  Chip,
  Dialog,
  Field,
  IconButton,
  Input,
  Label,
  Menu,
  Meta,
  PaneSwap,
  Pill,
  Segmented,
  Toggle,
  type MenuItem,
} from '@strukt/ui-kit';
import { ComposerFrame, type ComposerChip } from '../ai/ComposerFrame';
import type { ModelPickerProps } from '../ai/ModelPicker';
import { clsx } from 'clsx';
import {
  AtSign,
  Book,
  Box,
  Brain,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Clock,
  Compass,
  Maximize2,
  MessagesSquare,
  Paperclip,
  Plus,
  Server,
  Ticket,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import aiStyles from '../ai/Ai.module.css';
import shell from '../shell/Shell.module.css';
import { useWorkspace } from '../data/workspace';
import { AppDashboards } from '../project/dashboards/Dashboards';
import { usePrefs } from '../data/prefs';
import { useUi } from '../store';
import { DashboardChangeCard, DashboardPlanCard } from './DashboardCards';
import { AddServerCard, ChoiceCard, SecretCard, SetupCard } from './SetupCards';
import { ConfirmCard, Inline, LiveTile, ReadyCard, Receipt, Rich, SpaceRows } from './HomeCards';
import styles from './Home.module.css';
import { MemoryPanel } from './Memory';
import { Overview } from './Overview';
import type { HomeChapter, HomeMessage, HomeTimeline } from './types';
import {
  errorText,
  HOME_LIVE_POLL_MS,
  HOME_POLL_MS,
  useHome,
  type ChatModelChoice,
  type HomeState,
} from './useHome';
import { dayOf } from '../ai/Chapters';
import { PromptField } from '../ai/PromptField';
import { BarSep, CONTENT_ID, TopBar } from '../shell/TopBar';

/** A message's time, written like a space's timeline and Home's Morning brief: "9:04 AM". */
const hhmm = (at: number) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

const dayLabel = (at: number, now = Date.now()) => dayOf(at, now, true);

const chapterName = (c: { seq: number; title: string }) =>
  !c.title || c.title === `Chapter ${c.seq}` ? `Chapter ${c.seq}` : `Chapter ${c.seq}: ${c.title}`;

/** "Home" and "3:42 PM" (or the project's name in its chat), with Home's mark. */
export function Who({ at, note }: { at?: number; note?: string }) {
  const projectId = useHome((s) => s.projectId);
  const who = useHome((s) => s.who);
  const project = useWorkspace((s) => (projectId ? s.projects.find((p) => p.id === projectId)?.name : null));
  return (
    <div className={aiStyles.who}>
      <img className={styles.mark} src={markUrl} alt="" width={18} height={18} />
      <span>{who ?? project ?? 'Home'}</span>
      <span>{at === undefined ? 'now' : hhmm(at)}</span>
      {note ? <span>{note}</span> : null}
    </div>
  );
}

/** What a chat's tools read, in plain words, for the folded line. */
const TOOL_WORDS: Record<string, string> = {
  server_states: 'server states',
  mcp_tools: 'server tools',
  mcp_forProject: "the project's servers",
  mcp_list: 'servers',
  mcp_resources: 'server resources',
  mcp_discover: 'API fields',
  dashboardBuilder_catalog: 'widgets',
  dashboardBuilder_sample: 'sample data',
  dashboards_get: 'the dashboard',
  dashboards_list: 'dashboards',
  ask_space: 'a space',
};
/** Tools that show a card: the card says what they did, so the line leaves them out. */
const CARD_TOOLS = new Set([
  'offer_choices',
  'propose_server',
  'ask_secret',
  'propose_setup',
  'start_work',
  'remember',
  'dashboardBuilder_build',
  'dashboardBuilder_change',
]);

/** "server tools, sample data (3)": each tool once, in the order first used. */
export function toolSummary(names: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const n of names) {
    if (CARD_TOOLS.has(n)) continue;
    const word = TOOL_WORDS[n] ?? n.replace(/_/g, ' ');
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return [...counts].map(([w, n]) => (n > 1 ? `${w} (${n})` : w)).join(', ');
}

/** Strukt tools Home used, folded into one quiet line. */
function ToolLine({ tools }: { tools: HomeMessage[] }) {
  const [open, setOpen] = useState(false);
  const summary = toolSummary(tools.map((t) => t.text));
  const bad = tools.some((t) => t.data.ok === false && !CARD_TOOLS.has(t.text));
  if (!summary) return null;
  return (
    <div className={styles.tools}>
      <button type="button" className={aiStyles.fold} onClick={() => setOpen(!open)} aria-expanded={open}>
        {open ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
        Looked at {summary}
        {bad ? <CircleAlert size={14} aria-hidden className={styles.badIcon} /> : null}
      </button>
      {open ? (
        <ul className={styles.toolList}>
          {tools.map((t) => (
            <li key={t.seq}>
              <code>{t.text}</code>{' '}
              {typeof t.data.output === 'string' ? <span>{t.data.output.slice(0, 400)}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** The conversation, with cards where Home made them. Tool calls fold between messages. */
export function Messages({ t }: { t: HomeTimeline }) {
  const out: React.ReactNode[] = [];
  let tools: HomeMessage[] = [];
  let lastDay = '';
  const flush = () => {
    if (tools.length) out.push(<ToolLine key={`t${tools[0]!.seq}`} tools={tools} />);
    tools = [];
  };
  for (const m of t.messages) {
    if (m.kind === 'tool') {
      tools.push(m);
      continue;
    }
    flush();
    const day = dayLabel(m.at);
    if (day !== lastDay) {
      out.push(
        <div key={`d${m.seq}`} className={aiStyles.sysline}>
          {day}
        </div>,
      );
      lastDay = day;
    }
    out.push(<Message key={m.seq} m={m} t={t} />);
  }
  flush();
  return <>{out}</>;
}

function Message({ m, t }: { m: HomeMessage; t: HomeTimeline }) {
  const ids = Array.isArray(m.data.spaceIds) ? (m.data.spaceIds as string[]) : [];
  switch (m.kind) {
    case 'user':
      // A pick from an options card: the card shows it, highlighted.
      if (typeof m.data.pick === 'string' && t.actions.some((a) => a.id === m.data.pick)) return null;
      return <div className={aiStyles.user}>{m.text}</div>;
    case 'assistant':
      return (
        <div className={clsx(aiStyles.ai, styles.ai)}>
          <Who at={m.at} />
          <Rich text={m.text} />
        </div>
      );
    case 'brief':
    case 'digest':
      return (
        <div className={clsx(aiStyles.ai, styles.ai)}>
          <Who at={m.at} note={m.kind === 'brief' ? 'morning brief' : 'digest'} />
          <p>
            <Inline text={m.text} />
          </p>
          <SpaceRows ids={ids} spaces={t.spaces} />
        </div>
      );
    case 'action': {
      const action = t.actions.find((a) => a.id === m.data.actionId);
      if (!action) return null;
      // Options the chat offered again in another form: only the newest set shows.
      if (action.kind === 'choose' && (action.result as { replaced?: unknown } | null)?.replaced) return null;
      return (
        <div className={clsx(aiStyles.ai, styles.ai)}>
          {action.kind === 'create_space' ? (
            <ReadyCard action={action} />
          ) : action.kind === 'add_server' ? (
            <AddServerCard action={action} />
          ) : action.kind === 'server_secret' ? (
            <SecretCard action={action} />
          ) : action.kind === 'choose' ? (
            <ChoiceCard action={action} />
          ) : action.kind === 'setup' ? (
            <SetupCard action={action} />
          ) : action.path === 'dashboardBuilder.build' ? (
            <DashboardPlanCard action={action} />
          ) : action.path === 'dashboardBuilder.change' ? (
            <DashboardChangeCard action={action} />
          ) : (
            <ConfirmCard action={action} />
          )}
        </div>
      );
    }
    case 'system': {
      const carried = Array.isArray(m.data.carried) ? (m.data.carried as string[]) : null;
      if (carried)
        return (
          <div className={aiStyles.carry}>
            <Label className={styles.blueLabel}>
              Carried into {t.chapter ? `chapter ${t.chapter.seq}` : 'this chapter'}
            </Label>
            <ul>
              {carried.map((c, i) => (
                <li key={i}>
                  <Inline text={c.replace(/^- /, '')} />
                </li>
              ))}
              <li>Home memory and open to-dos</li>
            </ul>
            <span className={styles.lo}>
              The last chapter is kept in full. Open it from the chapter menu.
            </span>
          </div>
        );
      const receipt = Array.isArray(m.data.receipt) ? (m.data.receipt as string[]) : null;
      const spaceId = typeof m.data.spaceId === 'string' ? m.data.spaceId : null;
      if (receipt && spaceId)
        return (
          <div className={clsx(aiStyles.ai, styles.ai)}>
            <Who at={m.at} />
            <Receipt items={receipt} />
            <LiveTile id={spaceId} fallback={t.spaces.find((s) => s.id === spaceId)} />
            <p>It started from the brief. I'll tell you here if it needs you.</p>
          </div>
        );
      return <div className={styles.sys}>{m.text}</div>;
    }
    case 'error':
      return (
        <div className={aiStyles.error} role="alert">
          <CircleAlert size={16} aria-hidden />
          {m.text}
        </div>
      );
    default:
      return null;
  }
}

/** Start a new Home chapter: review the handover, choose what to carry. */
function NewChapterDialog({ next, onClose }: { next: number; onClose: () => void }) {
  const act = useHome((s) => s.act);
  const [title, setTitle] = useState('');
  const [handover, setHandover] = useState('');
  const [drafting, setDrafting] = useState(Boolean(window.strukt));
  const [todos, setTodos] = useState(true);
  const [last, setLast] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  useEffect(() => {
    let live = true;
    const b = window.strukt;
    if (!b) return;
    b.write<{ handover: string }>('home.draftHandover', {})
      .then((d) => live && setHandover(d.handover))
      .catch((e: unknown) => live && setError(errorText(e)))
      .finally(() => live && setDrafting(false));
    return () => {
      live = false;
    };
  }, []);
  async function start() {
    setStarting(true);
    const out = await act('home.newChapter', {
      ...(title.trim() ? { title: title.trim() } : {}),
      ...(handover.trim() ? { handover: handover.trim() } : {}),
      carryTodos: todos,
      carryLastMessages: last,
    });
    setStarting(false);
    if (out) onClose();
  }
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      width={560}
      title="Start a new chapter in Home"
      description={`Home starts a fresh session with a short handover instead of the whole conversation. Chapter ${next - 1} stays here, readable.`}
      footer={
        <>
          <span className={styles.footNote}>
            <Clock size={14} aria-hidden /> Home also does this at the end of each day
          </span>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            loading={starting}
            disabled={drafting || !window.strukt}
            onClick={() => void start()}
          >
            Start chapter {next}
          </Button>
        </>
      }
    >
      <Field label="Name">
        {(ids) => (
          <Input
            id={ids.id}
            value={title}
            placeholder={`Chapter ${next}`}
            onChange={(e) => setTitle(e.target.value)}
          />
        )}
      </Field>
      <Field label="Handover, written by Home. You can edit it." {...(error ? { error } : {})}>
        {(ids) => (
          <PromptField
            id={ids.id}
            aria-describedby={ids.describedBy}
            value={drafting ? '' : handover}
            placeholder={drafting ? 'Writing the handover…' : ''}
            disabled={drafting}
            onChange={(e) => setHandover(e.target.value)}
          />
        )}
      </Field>
      <div className={styles.carryOpts}>
        <Label>Also carry over</Label>
        <Toggle
          checked
          disabled
          onChange={() => {}}
          label="Home memory: your preferences, project facts and rules (always kept)"
        />
        <Toggle checked={todos} onChange={setTodos} label="Open to-dos and questions across spaces" />
        <Toggle checked={last} onChange={setLast} label="Last 5 messages word for word" />
      </div>
    </Dialog>
  );
}

function ChapterMenu({ t, onNew }: { t: HomeTimeline; onNew: () => void }) {
  const view = useHome((s) => s.view);
  const shown = t.chapter;
  const items: MenuItem[] = [
    ...[...t.chapters].reverse().map((c: HomeChapter) => ({
      label: c.title || `Chapter ${c.seq}`,
      icon: <>{c.seq}</>,
      description:
        c.status === 'open' ? (
          'Current, live session'
        ) : (
          <Meta>
            {dayLabel(c.endedAt ?? c.startedAt)}
            {`${c.turns} turns`}
            kept in full
          </Meta>
        ),
      trailing:
        c.status === 'open' ? (
          <Pill tone="green" dot>
            now
          </Pill>
        ) : (
          <ChevronRight size={16} aria-hidden />
        ),
      current: shown?.id === c.id,
      onSelect: () => view(c.status === 'open' ? null : c.id),
    })),
    {
      label: 'New chapter',
      icon: <Plus size={14} aria-hidden />,
      onSelect: onNew,
      disabled: t.running,
      separatorBefore: true,
    },
  ];
  return (
    <Menu
      width={380}
      heading="Chapters"
      trigger={
        <button type="button" className={aiStyles.chsel} aria-label="Chapters">
          <Book aria-hidden />
          <span>{shown ? chapterName(shown) : 'Chapter 1'}</span>
          <ChevronDown aria-hidden />
        </button>
      }
      items={items}
    />
  );
}

/**
 * A project's chat (D18.4): the project it is scoped to and the MCP servers it can use. Home
 * leaves it out.
 */
export interface ChatScope {
  name: string;
  servers: { id: string; name: string }[];
  /** "Explore this server": reads a server's tools and asks what to watch. */
  explore: (serverId: string) => void;
  /** "Make a dashboard from …" (D18.7): a dashboard conversation about one server. */
  dashboard?: (serverId: string) => void;
}

const SUGGESTIONS = [
  'What needs me?',
  'Start everything in the queue that fits',
  'What did the spaces finish today?',
];

/** What goes with a message to Home: spaces and projects it is about, and source files. */
interface HomeContext {
  spaces: { id: string; title: string; branch: string }[];
  projects: { id: string; name: string }[];
  sources: { name: string; text: string }[];
}
const NO_CONTEXT: HomeContext = { spaces: [], projects: [], sources: [] };
/** The most of a source file Home gets, so the message stays inside its limit. */
const SOURCE_MAX = 12_000;

/** The message with what you picked written out after it, in plain words. */
export function withContext(text: string, c: HomeContext): string {
  const parts = [text.trim()];
  if (c.spaces.length)
    parts.push(
      ['About these spaces:', ...c.spaces.map((s) => `- ${s.title} (${s.id}, branch ${s.branch})`)].join(
        '\n',
      ),
    );
  if (c.projects.length)
    parts.push(['About these projects:', ...c.projects.map((p) => `- ${p.name} (${p.id})`)].join('\n'));
  for (const s of c.sources) {
    const fence = '`'.repeat(Math.max(3, ...[...s.text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
    parts.push(`Source: ${s.name}\n${fence}\n${s.text}\n${fence}`);
  }
  return parts.join('\n\n').slice(0, 20_000);
}

function Composer({ t, scope }: { t: HomeTimeline | null; scope?: ChatScope }) {
  const send = useHome((s) => s.send);
  const act = useHome((s) => s.act);
  const preview = useHome((s) => s.preview);
  const choice = useHome((s) => s.choice);
  const allSpaces = useWorkspace((s) => s.spaces);
  const allProjects = useWorkspace((s) => s.projects);
  const [text, setText] = useState('');
  const [context, setContext] = useState<HomeContext>(NO_CONTEXT);
  const [problem, setProblem] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const fresh = !t?.messages.some((m) => m.kind === 'user');
  const running = Boolean(t?.running);
  async function submit(value = text) {
    if (!value.trim() || running) return;
    const kept = context;
    setText('');
    setContext(NO_CONTEXT);
    if (!(await send(withContext(value, kept)))) {
      setText(value);
      setContext(kept);
    }
  }
  async function addSources(files: File[]) {
    for (const file of files) {
      if (
        file.size > 2 * 1024 * 1024 ||
        !/^text\/|json|xml|yaml|javascript|typescript/.test(file.type || 'text/')
      )
        setProblem(`${file.name} isn't a text file Home can read.`);
      else {
        const body = (await file.text()).slice(0, SOURCE_MAX);
        setContext((c) => ({ ...c, sources: [...c.sources, { name: file.name, text: body }] }));
        setProblem(null);
      }
    }
  }
  const chips: ComposerChip[] = [
    ...context.spaces.map((s) => ({
      key: `s:${s.id}`,
      icon: <AtSign size={12} aria-hidden />,
      label: s.title,
      onRemove: () => setContext((c) => ({ ...c, spaces: c.spaces.filter((x) => x.id !== s.id) })),
    })),
    ...context.projects.map((p) => ({
      key: `p:${p.id}`,
      icon: <Box size={12} aria-hidden />,
      label: p.name,
      onRemove: () => setContext((c) => ({ ...c, projects: c.projects.filter((x) => x.id !== p.id) })),
    })),
    ...context.sources.map((f, i) => ({
      key: `f:${i}:${f.name}`,
      icon: <Paperclip size={12} aria-hidden />,
      label: f.name,
      onRemove: () => setContext((c) => ({ ...c, sources: c.sources.filter((x) => x !== f) })),
    })),
  ];
  const above = (
    <>
      {fresh ? (
        <div className={styles.sugg}>
          {(scope
            ? [`What needs me in ${scope.name}?`, `What did ${scope.name} cost this month?`]
            : SUGGESTIONS
          ).map((s) => (
            <button key={s} type="button" disabled={preview} onClick={() => void submit(s)}>
              {s}
            </button>
          ))}
          {scope?.servers.slice(0, 2).map((m) => (
            <button
              key={m.id}
              type="button"
              disabled={preview || running}
              onClick={() => scope.explore(m.id)}
            >
              Explore {m.name}
            </button>
          ))}
          {scope?.dashboard && scope.servers[0] ? (
            <button
              type="button"
              disabled={preview || running}
              onClick={() => scope.dashboard!(scope.servers[0]!.id)}
            >
              Make a dashboard from {scope.servers[0].name}
            </button>
          ) : null}
        </div>
      ) : null}
      {problem ? (
        <div className={aiStyles.error} role="alert" style={{ marginBottom: 'var(--s-4)' }}>
          {problem}
        </div>
      ) : null}
    </>
  );
  const tools = (
    <>
      <Menu
        heading="About a space"
        trigger={
          <Chip asButton disabled={preview} icon={<AtSign />}>
            Space
          </Chip>
        }
        items={
          allSpaces.length
            ? allSpaces.map((s) => ({
                label: s.title,
                onSelect: () =>
                  setContext((c) =>
                    c.spaces.some((x) => x.id === s.id)
                      ? c
                      : { ...c, spaces: [...c.spaces, { id: s.id, title: s.title, branch: s.branch }] },
                  ),
              }))
            : [{ label: 'No spaces yet', disabled: true, onSelect: () => {} }]
        }
      />
      {scope ? (
        <Menu
          heading="Explore a server"
          trigger={
            <Chip asButton disabled={preview} icon={<Server />}>
              {scope.servers.length} MCP {scope.servers.length === 1 ? 'server' : 'servers'}
            </Chip>
          }
          items={
            scope.servers.length
              ? scope.servers.map((m) => ({
                  label: `Explore ${m.name}`,
                  icon: <Compass size={14} />,
                  onSelect: () => scope.explore(m.id),
                }))
              : [{ label: 'No MCP servers yet', disabled: true, onSelect: () => {} }]
          }
        />
      ) : (
        <Menu
          heading="About a project"
          trigger={
            <Chip asButton disabled={preview} icon={<Box />}>
              Project
            </Chip>
          }
          items={
            allProjects.length
              ? allProjects.map((p) => ({
                  label: p.name,
                  onSelect: () =>
                    setContext((c) =>
                      c.projects.some((x) => x.id === p.id)
                        ? c
                        : { ...c, projects: [...c.projects, { id: p.id, name: p.name }] },
                    ),
                }))
              : [{ label: 'No projects yet', disabled: true, onSelect: () => {} }]
          }
        />
      )}
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        aria-hidden
        tabIndex={-1}
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          void addSources(files);
        }}
      />
      <Chip
        asButton
        disabled={preview}
        icon={<Paperclip />}
        aria-label="Add a source file"
        onClick={() => fileInput.current?.click()}
      >
        Source
      </Chip>
    </>
  );
  return (
    <ComposerFrame
      above={above}
      chips={chips}
      value={text}
      onChange={setText}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          void submit();
        }
      }}
      label={scope ? `Message ${scope.name}'s chat` : 'Message Home'}
      placeholder={
        scope
          ? `Ask about ${scope.name}, or start work in it…`
          : fresh
            ? 'Ask, plan or start work in any project…'
            : 'Reply to Home…'
      }
      disabled={preview}
      picker={choice ? chatPicker(choice, running, act) : null}
      tools={tools}
      note={scope ? `Scoped to ${scope.name}. Changes ask you first` : 'Changes ask you first'}
      context={t ? t.context : { percent: 0 }}
      busy={running}
      canSend={Boolean(text.trim())}
      onSend={() => void submit()}
      onStop={() => void act('home.stop', {})}
    />
  );
}

/** The provider, model and effort menu of a Home-style chat (Home, a project's, the builder). */
export function chatPicker(
  choice: ChatModelChoice,
  running: boolean,
  act: HomeState['act'],
): ModelPickerProps {
  return {
    providers: choice.providers,
    provider: choice.provider,
    models: choice.models,
    model: choice.model,
    effort: choice.effort,
    effortSupported: choice.effortSupported,
    disabled: running,
    onProvider: (provider) => void act('home.setProvider', { provider }),
    onModel: (model, effort) => void act('home.setModel', { model, ...(effort ? { effort } : {}) }),
  };
}

/** The chat column: Home's, or a project's when `scope` is given (inside ChatStoreProvider). */
export function Chat({ scope }: { scope?: ChatScope } = {}) {
  const t = useHome((s) => s.timeline);
  const error = useHome((s) => s.error);
  const memoryOpen = useHome((s) => s.memoryOpen);
  const view = useHome((s) => s.view);
  const viewing = useHome((s) => s.viewing);
  const scroller = useRef<HTMLDivElement>(null);
  const count = t?.messages.length ?? 0;
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [count, t?.streaming]);
  const fresh = t && !t.messages.some((m) => m.kind === 'user');
  const you = usePrefs((s) => s.name);
  return (
    <div className={styles.body}>
      <div className={styles.chatcol}>
        <div className={aiStyles.msgs} ref={scroller}>
          <div className={aiStyles.msgsIn} data-conversation="home">
            {t && t.chapters.length > 1 && !viewing && !scope ? (
              <span className={styles.lo}>
                <Book size={14} aria-hidden /> {t.chapters.length - 1} earlier chapter
                {t.chapters.length > 2 ? 's' : ''}. Open them from the chapter menu
              </span>
            ) : null}
            {viewing ? (
              <div className={aiStyles.carry}>
                <Label className={styles.blueLabel}>A closed chapter, kept in full</Label>
                <div>
                  <Button size="sm" onClick={() => view(null)}>
                    Back to the current chapter
                  </Button>
                </div>
              </div>
            ) : null}
            {fresh && !viewing ? (
              <div className={styles.greet}>
                <span className={styles.appicon} aria-hidden="true">
                  <img src={markUrl} width={34} height={34} alt="" />
                </span>
                <h2>
                  {scope
                    ? `Ask about ${scope.name}`
                    : you
                      ? `What should we work on, ${you}?`
                      : 'What should we work on?'}
                </h2>
                <p>
                  {t.chapter ? `Chapter ${t.chapter.seq}. ` : ''}
                  {scope
                    ? `This chat knows ${scope.name}'s spaces, settings, usage and connections`
                    : 'Home knows every project and space'}
                </p>
              </div>
            ) : null}
            {t ? <Messages t={t} /> : null}
            {t?.running ? (
              <div className={clsx(aiStyles.ai, styles.ai)}>
                <Who note="writing" />
                {t.streaming ? (
                  <Rich text={t.streaming} />
                ) : (
                  <p className={styles.lo}>Looking at your projects and spaces…</p>
                )}
              </div>
            ) : null}
            {t?.suggestChapter ? (
              <div className={aiStyles.carry}>
                <span>Home's context is {t.context.percent}% full. A new chapter keeps answers quick.</span>
              </div>
            ) : null}
            {error ? (
              <div className={aiStyles.error} role="alert">
                <CircleAlert size={16} aria-hidden />
                {error}
              </div>
            ) : null}
          </div>
        </div>
        {viewing ? null : <Composer t={t} {...(scope ? { scope } : {})} />}
      </div>
      {memoryOpen ? <MemoryPanel /> : null}
    </div>
  );
}

/** Home's chat in Overview's side column: the same conversation, with a way to open it full. */
function SideChat({ onOpen }: { onOpen: () => void }) {
  return (
    <>
      <div className={styles.sideHead}>
        <span className={styles.appicon} aria-hidden="true">
          <img src={markUrl} width={14} height={14} alt="" />
        </span>
        <h2>Home</h2>
        <small>Knows every project and space</small>
        <IconButton label="Open the chat" icon={<Maximize2 size={14} />} onClick={onOpen} />
      </div>
      <Chat />
    </>
  );
}

/** Home: Chat (the long-running conversation), Overview or Dashboards, as in the mock. */
export function HomeView() {
  const tab = useUi((s) => s.homeTab);
  const setTab = useUi((s) => s.setHomeTab);
  const t = useHome((s) => s.timeline);
  const load = useHome((s) => s.load);
  const memoryOpen = useHome((s) => s.memoryOpen);
  const setMemoryOpen = useHome((s) => s.setMemoryOpen);
  const [newChapter, setNewChapter] = useState(false);
  const sideChat = useUi((s) => s.homeSideChat);
  const setSideChat = useUi((s) => s.setHomeSideChat);
  const chatShown = tab === 'chat' || (tab === 'overview' && sideChat);
  const running = Boolean(t?.running);
  useEffect(() => {
    if (!chatShown) return;
    void load();
    const timer = setInterval(() => void load(), running ? HOME_LIVE_POLL_MS : HOME_POLL_MS);
    return () => clearInterval(timer);
  }, [chatShown, load, running]);
  return (
    <>
      <TopBar
        title="Home"
        sub={
          tab === 'chat'
            ? 'One long conversation that knows every project and space'
            : tab === 'dashboards'
              ? 'Dashboards across your projects and app-wide servers'
              : 'All projects, spaces, inbox and queue'
        }
        center={
          <Segmented
            kind="tabs"
            label="Home view"
            value={tab}
            onChange={setTab}
            controls={() => CONTENT_ID}
            options={[
              { value: 'overview', label: 'Overview' },
              { value: 'chat', label: 'Chat' },
              { value: 'dashboards', label: 'Dashboards' },
            ]}
          />
        }
        actions={
          tab === 'chat' ? (
            <>
              {t ? <ChapterMenu t={t} onNew={() => setNewChapter(true)} /> : null}
              <Button
                variant="ghost"
                icon={<Brain size={14} />}
                aria-pressed={memoryOpen}
                onClick={() => setMemoryOpen(!memoryOpen)}
              >
                Memory
              </Button>
              <Button
                icon={<Plus size={14} />}
                disabled={running || !t?.chapter}
                onClick={() => setNewChapter(true)}
              >
                New chapter
              </Button>
            </>
          ) : tab === 'overview' ? (
            <>
              <IconButton
                label="Chat beside the overview"
                icon={<MessagesSquare size={16} />}
                pressed={sideChat}
                onClick={() => setSideChat(!sideChat)}
              />
              <BarSep />
              <Button
                icon={<Ticket size={14} />}
                onClick={() => useUi.getState().openDialog({ kind: 'createTicket' })}
              >
                Create ticket
              </Button>
              <Button
                variant="primary"
                icon={<Plus size={14} />}
                onClick={() => useUi.getState().openDialog({ kind: 'newSpace' })}
              >
                New space
              </Button>
            </>
          ) : null
        }
      />
      {tab === 'chat' ? (
        <Chat />
      ) : tab === 'dashboards' ? (
        <PaneSwap id="dashboards" className={shell.vbodyBleed}>
          <AppDashboards />
        </PaneSwap>
      ) : (
        <PaneSwap id="overview" className={shell.vbody}>
          <Overview chat={sideChat ? <SideChat onOpen={() => setTab('chat')} /> : undefined} />
        </PaneSwap>
      )}
      {newChapter && t?.chapter ? (
        <NewChapterDialog next={t.chapter.seq + 1} onClose={() => setNewChapter(false)} />
      ) : null}
    </>
  );
}
