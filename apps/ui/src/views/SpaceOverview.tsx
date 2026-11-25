import { SECURITY_CHECK_REQUEST, type GlossaryTerm } from '@strukt/shared/browser';
import { Hint } from '../shell/Hint';
import { Button, Dialog, Meter, Skeleton } from '@strukt/ui-kit';
import { clsx } from 'clsx';
import {
  Check,
  Circle,
  FileCode2,
  GitBranch,
  GitCommitHorizontal,
  Globe,
  Link2,
  MemoryStick,
  PenTool,
  Settings,
  ShieldCheck,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Announce } from '../ai/Announce';
import { InboxCardView } from '../ai/InboxCards';
import type { Entry } from '../ai/types';
import { aiBridge, useAiSession } from '../ai/useAi';
import { modelLabel, tokens } from '../data/activity';
import {
  bytes,
  heavyTerminalsText,
  stopSpaceTerminals,
  useHeavyTerminals,
  type HeavyTerminals,
  type Usage,
} from '../data/governor';
import { fixSpaceHooks, hooksMissingText, useSpaceHooks } from '../data/hooks';
import { shortUrl, useLiveUrls } from '../data/listening';
import { usePrefs, useVibe } from '../data/prefs';
import { useWorkspace } from '../data/workspace';
import { showSpaceTerminal, terminalsAvailable } from '../terminal/terminals';
import card from '../project/Project.module.css';
import { ReviewCards } from '../review/ReviewCards';
import { useReferences } from '../review/usePr';
import { useSkills } from '../skills/useSkills';
import { useUi } from '../store';
import { SpaceSettings } from './SpaceSettings';
import { UsageDialog } from './UsageDialog';
import styles from './SpaceOverview.module.css';
import { agentName } from '../ai/AiSpace';
import { SignInFix } from '../ai/SignInFix';
import { useStateFacts } from '../data/spaceState';
import { HoldNotice } from '../travel/HoldNotice';
import { SpaceStateCard, stateBoard } from './SpaceStateCard';

/** Processes, usage and the timeline move on their own; read them again this often. */
const POLL_MS = 5000;

/** Reference roles in plain words. */
const ROLE_LABEL: Record<string, string> = {
  source: 'UI source of truth',
  target: 'Visual target',
  context: 'Context only',
  compare: 'Compare before / after',
};

const KIND_ICON: Record<string, ReactNode> = {
  repo: <GitBranch size={16} aria-hidden />,
  site: <Globe size={16} aria-hidden />,
  figma: <PenTool size={16} aria-hidden />,
  files: <FileCode2 size={16} aria-hidden />,
};

interface Turn {
  model: string | null;
  usage: Record<string, { input?: number; output?: number; cacheRead?: number; cacheWrite?: number }>;
  costUsd: number;
  startedAt: number;
}

/** One moment of the space's timeline (spaces.timeline). */
interface Moment {
  seq: number;
  at: number;
  text: string;
  tone: 'ok' | 'warn' | 'bad' | 'info';
}

/** One item of the agent's own task list. */
export interface AgentTask {
  text: string;
  state: 'done' | 'now' | 'todo';
}

const money = (n: number) => `$${n.toFixed(2)}`;
const startOfToday = () => new Date().setHours(0, 0, 0, 0);

/** "12m ago", "3h ago", or the day: the same short form as the rest of the app. */
export function ago(at: number, now = Date.now()): string {
  const min = Math.round((now - at) / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min}m ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h}h ago`;
  return new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/**
 * The agent's task list as it last wrote it: the newest to-do list tool call in the
 * conversation. Null when it never made one.
 */
export function agentTasks(entries: readonly Entry[]): AgentTask[] | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!;
    if (e.kind !== 'tool_use' || e.data.name !== 'TodoWrite') continue;
    const todos = (e.data.input as { todos?: unknown } | undefined)?.todos;
    if (!Array.isArray(todos)) return null;
    return todos.flatMap((t) => {
      const item = t as { content?: unknown; status?: unknown };
      if (typeof item.content !== 'string' || !item.content.trim()) return [];
      const state: AgentTask['state'] =
        item.status === 'completed' ? 'done' : item.status === 'in_progress' ? 'now' : 'todo';
      return [{ text: item.content.trim(), state }];
    });
  }
  return null;
}

/**
 * Reads `path` now and every POLL_MS while mounted; null until the first answer. Reads go
 * through the AI bridge, so the browser preview shows the space's own sample usage and timeline.
 */
function usePoll<T>(
  path: Parameters<NonNullable<Window['strukt']>['query']>[0],
  input: unknown,
  key: string,
) {
  const [value, setValue] = useState<T | null>(null);
  useEffect(() => {
    const bridge = aiBridge();
    let live = true;
    const load = () =>
      bridge
        .query<T>(path, input)
        .then((v) => live && setValue(v))
        .catch(() => {});
    void load();
    const timer = setInterval(load, POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
    // `key` names the input.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, key]);
  return value;
}

/** The facts a Vibe coder may not know, explained beside their labels. */
const FACT_TERMS: Partial<Record<string, GlossaryTerm>> = {
  Project: 'project',
  'Based on': 'branch',
  PR: 'pullRequest',
};

/** A card of the Overview, drawn like the project page's cards. */
export function Card({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section className={card.card} aria-label={title}>
      <div className={card.ch}>
        <h2>{title}</h2>
        {right !== undefined && right !== null ? <div className={card.chR}>{right}</div> : null}
      </div>
      {children}
    </section>
  );
}

/**
 * A space's Overview, the third view beside Editor and AI: what waits on you, the agent's
 * tasks, where the work stands with its checks, review and PR, and on the side what happened,
 * what runs, what it cost and the context it uses.
 */
export function SpaceOverview({ spaceId, onOpenAi }: { spaceId: string; onOpenAi: () => void }) {
  const space = useWorkspace(
    (s) => s.spaces.find((x) => x.id === spaceId) ?? s.archived.find((x) => x.id === spaceId),
  );
  const project = useWorkspace((s) => s.projects.find((p) => p.id === space?.projectId));
  const all = useWorkspace((s) => s.spaces);
  const projects = useWorkspace((s) => s.projects);
  const e = space?.engine;
  const env = useWorkspace((s) =>
    e?.environmentId && space
      ? s.environments[space.projectId]?.find((x) => x.id === e.environmentId)
      : undefined,
  );
  const stackedOn = all.find((x) => x.id === e?.stackedOn);
  const session = useAiSession(spaceId);
  const held = useStateFacts(spaceId);
  const agent = agentName(session.timeline?.live.provider ?? '');
  const vibe = useVibe();
  const references = useReferences(spaceId, Boolean(e));
  const processes = usePoll<Usage | null>('governor.processes', undefined, 'p');
  const heavy = useHeavyTerminals(spaceId);
  const urls = useLiveUrls(spaceId);
  const moments = usePoll<Moment[]>('spaces.timeline', { spaceId, limit: 12 }, spaceId) ?? [];
  const usage = usePoll<{ turns: Turn[] }>('ai.usage', { spaceId, limit: 500 }, spaceId);
  const installed = useSkills((s) => s.installed);
  const go = useUi((s) => s.go);
  const showCost = usePrefs((s) => s.showCost);
  const openAsk = useUi((s) => s.setSpaceAsk);
  const [settings, setSettings] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  useEffect(() => {
    if (space) void useWorkspace.getState().loadEnvironments(space.projectId);
  }, [space]);
  useEffect(() => {
    if (!installed) void useSkills.getState().load();
  }, [installed]);
  if (!space) return null;
  const board = stateBoard(space);

  const live = Boolean(e);
  const open = (session.timeline?.cards ?? []).filter((c) => c.state === 'open');
  const tasks = agentTasks(session.timeline?.entries ?? []);
  const done = tasks?.filter((t) => t.state === 'done').length ?? 0;

  // The facts under the title.
  const ports = e?.portStart ? `${e.portStart}–${String(e.portStart + 9).slice(-2)}` : null;
  const facts: [string, ReactNode][] = [
    ['Project', project ? `${project.name}` : ''],
    [
      'Ticket',
      <button
        key="t"
        type="button"
        className={card.lnk}
        onClick={() => openAsk({ spaceId, kind: 'ticket' })}
        title={space.ticket ? 'Change the linked ticket' : undefined}
      >
        {space.ticket ?? 'Link or create'}
      </button>,
    ],
    ['Based on', stackedOn ? `${stackedOn.title} (${e?.base})` : (e?.base ?? '')],
    ['Environment', env?.name ?? ''],
    [
      'PR',
      e?.pr?.key ? (
        e.pr.url ? (
          <a key="pr" href={e.pr.url} target="_blank" rel="noreferrer">
            {e.pr.key} ↗
          </a>
        ) : (
          e.pr.key
        )
      ) : (
        ''
      ),
    ],
    ['Ports', ports ?? ''],
  ];
  const shown = facts.filter(([, v]) => v !== '');

  // Processes: this space's groups from the last sample.
  const groups = (processes?.groups ?? []).filter((g) => g.spaceId === spaceId);
  // A Vibe coder sees one line for the app they're making, at the first URL it serves.
  const vibeApp = vibe && Boolean(e?.portStart) && groups.some((g) => !g.stopped);
  const total = groups.reduce((n, g) => n + g.bytes, 0);

  // Usage today, by model.
  const today = (usage?.turns ?? []).filter((t) => t.startedAt >= startOfToday());
  const byModel = new Map<string, number>();
  for (const t of today)
    for (const [model, u] of Object.entries(t.usage))
      byModel.set(model, (byModel.get(model) ?? 0) + (u.input ?? 0) + (u.output ?? 0));
  const todayUsd = today.reduce((n, t) => n + t.costUsd, 0);
  const todayTokens = [...byModel.values()].reduce((n, v) => n + v, 0);

  // Skills: the repo's, else the global ones.
  const scopes = installed ?? [];
  const repoScope = scopes.find((s) => s.scope === space.projectId);
  const globalScope = scopes.find((s) => s.scope === 'global');
  const skills = repoScope?.skills.length ? repoScope.skills : (globalScope?.skills ?? []);

  return (
    <section className={clsx(card.ov, styles.page)} aria-label="Overview">
      <div className={styles.facts}>
        <dl>
          {shown.map(([k, v]) => (
            <div key={k}>
              <dt>
                {k}
                {FACT_TERMS[k] ? <Hint term={FACT_TERMS[k]} /> : null}
              </dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        {live ? (
          <Button
            size="sm"
            variant="ghost"
            icon={<Settings size={14} />}
            aria-pressed={settings}
            onClick={() => setSettings(!settings)}
          >
            Space settings
          </Button>
        ) : null}
      </div>
      {settings && live ? (
        <Card title="Settings for this space">
          <SpaceSettings spaceId={spaceId} />
        </Card>
      ) : null}
      <Announce timeline={session.timeline} agent={agent} />
      {space ? <SpaceStateCard space={space} /> : null}
      {/* The space's state, when something holds it: sign-in, memory, usage or offline. */}
      {held.signInFailed ? <SignInFix /> : <HoldNotice hold={held.hold} agent={agent} overview />}
      <HooksNote spaceId={spaceId} noTerminal={!terminalsAvailable()} />

      <div className={card.cols}>
        <div className={card.main}>
          {/* The conversation's first read: a quiet placeholder, never an empty board. */}
          {live && !session.timeline && !session.error ? (
            <section className={card.card} aria-label="Loading" aria-busy="true">
              <Skeleton label="Loading the space" lines={4} last="40%" className={styles.loading} />
            </section>
          ) : null}
          {open.length ? (
            <section className={styles.waiting} aria-label="Waiting on you">
              <div className={card.ch}>
                <h2>Waiting on you</h2>
                <div className={card.chR}>
                  <button type="button" className={card.lnk} onClick={onOpenAi}>
                    Open the conversation
                  </button>
                </div>
              </div>
              {open.map((c) => (
                <InboxCardView
                  key={c.id}
                  card={c}
                  on={{ answer: (id, a) => void session.answerCard(id, a) }}
                />
              ))}
            </section>
          ) : null}

          {vibe ? (
            <Card title="Security">
              <p className={styles.mut}>
                Ask the AI to check what this space changed for security problems before you share it.
              </p>
              <div>
                <Button
                  size="sm"
                  icon={<ShieldCheck size={14} />}
                  onClick={() => {
                    void session.send(SECURITY_CHECK_REQUEST);
                    onOpenAi();
                  }}
                >
                  Check security
                </Button>
              </div>
            </Card>
          ) : null}

          {tasks && tasks.length ? (
            <Card title="Tasks" right={`${done} of ${tasks.length}`}>
              <Meter
                value={done / tasks.length}
                tone="blue"
                label={`${done} of ${tasks.length} tasks done`}
              />
              <ul className={styles.tasks}>
                {tasks.map((t, i) => (
                  <li key={i} className={styles[t.state]}>
                    {t.state === 'done' ? (
                      <Check size={14} aria-label="Done" />
                    ) : (
                      <Circle size={14} aria-label={t.state === 'now' ? 'In progress' : 'To do'} />
                    )}
                    <span>{t.text}</span>
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}

          {/* Archived: only Restore applies. Setup failed: where it stands, no actions. */}
          {board === 'archived' ? null : (
            <ReviewCards spaceId={spaceId} waitingOnYou={open.length > 0} standsOnly={board === 'failed'} />
          )}
        </div>

        <div className={card.side}>
          <Card title="Timeline">
            {moments.length ? (
              <ol className={styles.timeline}>
                {moments.map((m) => (
                  <li key={m.seq} className={styles[`t-${m.tone}`]}>
                    <span className={styles.tText}>{m.text}</span>
                    <time className={styles.mut} dateTime={new Date(m.at).toISOString()}>
                      {ago(m.at)}
                    </time>
                  </li>
                ))}
              </ol>
            ) : (
              <p className={styles.mut}>Checks, PRs, chapters and engine pauses show here as they happen.</p>
            )}
          </Card>

          <Card title="Running here" right={total ? bytes(total) : undefined}>
            {vibeApp ? <VibeAppRunning spaceId={spaceId} port={e!.portStart!} url={urls[0]?.url} /> : null}
            <HeavyTerminalsNote spaceId={spaceId} noTerminal={!terminalsAvailable()} />
            {urls.length && !vibeApp ? (
              <ul className={styles.urls} aria-label="Live URLs">
                {urls.map((u) => (
                  <li key={u.url}>
                    <Globe size={14} aria-hidden />
                    <span className={styles.urlText} title={u.url}>
                      {shortUrl(u.url)}
                    </span>
                    {u.by ? <span className={styles.urlBy}>{u.by}</span> : null}
                    <a
                      className={styles.lnk}
                      href={u.url}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`Open ${shortUrl(u.url)}`}
                    >
                      Open
                    </a>
                  </li>
                ))}
              </ul>
            ) : null}
            {groups.length ? (
              <div className={styles.proc}>
                {groups.map((g) => (
                  <div key={g.id} style={{ display: 'contents' }}>
                    <span className={styles.pn}>
                      <i className={g.stopped ? styles.z : undefined} aria-hidden />
                      <span>{g.stopped ? `${g.label} (paused)` : g.label}</span>
                    </span>
                    <span className={styles.bar} aria-hidden>
                      <b style={{ width: `${total ? Math.round((g.bytes / total) * 100) : 0}%` }} />
                    </span>
                    <span className={styles.pm}>{g.stopped ? 'asleep' : bytes(g.bytes)}</span>
                  </div>
                ))}
              </div>
            ) : heavy || urls.length ? null : (
              <p className={styles.mut}>Nothing running for this space.</p>
            )}
            <button
              type="button"
              className={clsx(card.lnk, styles.start)}
              onClick={() => go({ view: 'activity' })}
            >
              Open in Activity
            </button>
          </Card>

          <Card
            title="Usage today"
            right={showCost ? `${money(todayUsd)} est.` : `${tokens(todayTokens)} tokens`}
          >
            {byModel.size ? (
              <p className={styles.mut}>
                {[...byModel].map(([model, n]) => `${modelLabel(model)} ${tokens(n)} tokens`).join(', ')}
              </p>
            ) : (
              <p className={styles.mut}>No AI usage today.</p>
            )}
            <button type="button" className={clsx(card.lnk, styles.start)} onClick={() => setUsageOpen(true)}>
              All AI usage
            </button>
          </Card>

          <Card title="Context">
            {references.length ? (
              references.map((r) => (
                <div key={r.id} className={styles.sref}>
                  {KIND_ICON[r.kind] ?? <Link2 size={16} aria-hidden />}
                  <span>
                    <b>{r.name}</b>
                    <small>{ROLE_LABEL[r.role] ?? r.role}</small>
                  </span>
                </div>
              ))
            ) : (
              <p className={styles.mut}>No references.</p>
            )}
            {skills.length ? (
              <div className={styles.skillrow} aria-label="Skills">
                {skills.slice(0, 6).map((s) => (
                  <span key={s.name}>{s.name}</span>
                ))}
                {skills.length > 6 ? <span>+{skills.length - 6}</span> : null}
              </div>
            ) : (
              <p className={styles.mut}>No skills installed.</p>
            )}
            <button
              type="button"
              className={clsx(card.lnk, styles.start)}
              onClick={() => go({ view: 'skills' })}
            >
              Manage skills
            </button>
          </Card>
        </div>
      </div>
      <UsageDialog open={usageOpen} onOpenChange={setUsageOpen} spaces={all} projects={projects} />
    </section>
  );
}

/**
 * The space's git hooks won't run: its hooks folder (husky's `.husky/_`) is missing, so git
 * commits without them and says nothing. Set up hooks copies it from the main checkout.
 */
function HooksNote({ spaceId, noTerminal }: { spaceId: string; noTerminal: boolean }) {
  const { hooks, reload } = useSpaceHooks(spaceId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!hooks?.missing) return null;
  const fix = async () => {
    setBusy(true);
    setError(null);
    try {
      await fixSpaceHooks(spaceId);
      reload();
    } catch (e) {
      setError(e instanceof Error ? e.message.replace(/^.*?Error: /, '') : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={styles.heavy} role="status">
      <div className={styles.heavyHead}>
        <GitCommitHorizontal size={14} aria-hidden />
        <span>{hooksMissingText(hooks.missing)}</span>
      </div>
      {error ? <span className={styles.heavyErr}>{error}</span> : null}
      <div className={styles.heavyActs}>
        {hooks.canFix ? (
          <button type="button" className={styles.lnk} disabled={busy} onClick={() => void fix()}>
            Set up hooks
          </button>
        ) : noTerminal ? (
          <span className={styles.mut}>Run the project's setup in a terminal in the space.</span>
        ) : (
          <button type="button" className={styles.lnk} onClick={() => void showSpaceTerminal(spaceId)}>
            Open terminal to run setup
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * A Vibe coder's app, running in the space (Window v3): where to see it, and Stop the app, which
 * asks first since it ends what runs.
 */
export function VibeAppRunning({
  spaceId,
  port,
  url: live,
}: {
  spaceId: string;
  port: number;
  url?: string;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const url = live ? shortUrl(live) : `localhost:${port}`;
  const stop = async () => {
    setBusy(true);
    setError(null);
    try {
      await stopSpaceTerminals(spaceId);
      setAsking(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={styles.heavy} role="status">
      <div className={styles.heavyHead}>
        <span>
          Your app is running at{' '}
          <a className={styles.lnk} href={live ?? `http://${url}`} target="_blank" rel="noreferrer">
            {url}
          </a>
        </span>
      </div>
      <div className={styles.heavyActs}>
        <button type="button" className={styles.lnk} aria-haspopup="dialog" onClick={() => setAsking(true)}>
          Stop the app…
        </button>
      </div>
      <Dialog
        open={asking}
        onOpenChange={(o) => (o ? undefined : setAsking(false))}
        title="Stop the app?"
        description={`It stops running at ${url}. Your changes stay. Ask the AI to start it again when you need it.`}
        footer={
          <>
            {error ? <span className={styles.heavyErr}>{error}</span> : <span style={{ flex: 1 }} />}
            <Button onClick={() => setAsking(false)}>Cancel</Button>
            <Button variant="danger" loading={busy} onClick={() => void stop()}>
              Stop the app
            </Button>
          </>
        }
      >
        {null}
      </Dialog>
    </div>
  );
}

/**
 * The space's terminals use too much memory (ADR 0053): how much, what runs there, and the way to
 * its terminal or to stop them. Stopping asks first, since it ends what runs in them.
 */
function HeavyTerminalsNote({ spaceId, noTerminal }: { spaceId: string; noTerminal: boolean }) {
  const heavy = useHeavyTerminals(spaceId);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!heavy) return null;
  const stop = async () => {
    setBusy(true);
    setError(null);
    try {
      await stopSpaceTerminals(spaceId);
      setAsking(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={styles.heavy} role="status">
      <div className={styles.heavyHead}>
        <MemoryStick size={14} aria-hidden />
        <span>{heavyTerminalsText(heavy)}</span>
      </div>
      <HeavyProcesses heavy={heavy} />
      <div className={styles.heavyActs}>
        {noTerminal ? null : (
          <button type="button" className={styles.lnk} onClick={() => void showSpaceTerminal(spaceId)}>
            Open terminal
          </button>
        )}
        <button type="button" className={styles.lnk} onClick={() => setAsking(true)}>
          Stop terminals…
        </button>
      </div>
      <Dialog
        open={asking}
        onOpenChange={(o) => (o ? undefined : setAsking(false))}
        title="Stop this space's terminals?"
        description="Everything running in them ends, like a dev server or a watcher. Unsaved work in them is lost. The space and its editor stay open."
        footer={
          <>
            {error ? <span className={styles.heavyErr}>{error}</span> : <span style={{ flex: 1 }} />}
            <Button onClick={() => setAsking(false)}>Cancel</Button>
            <Button variant="danger" loading={busy} onClick={() => void stop()}>
              Stop terminals
            </Button>
          </>
        }
      >
        {null}
      </Dialog>
    </div>
  );
}

/** Runtimes whose first argument says more than they do: `node next dev` reads as `next dev`. */
const RUNTIMES = new Set(['node', 'bun', 'deno', 'python', 'python3', 'ruby', 'java']);

/** A command as you'd type it: tools by name, not by path, without the runtime that runs them. */
export function shortCommand(command: string): string {
  const words = command
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (w.includes('/') && !w.startsWith('-') ? (w.split('/').pop() ?? w) : w));
  if (words.length > 1 && RUNTIMES.has(words[0]!)) {
    words.shift();
    // `python3 -m http.server` runs the module.
    if (words[0] === '-m' && words.length > 1) words.shift();
  }
  return words.join(' ');
}

/** The heaviest processes in the space's terminals, by name and memory. */
function HeavyProcesses({ heavy }: { heavy: HeavyTerminals }) {
  return (
    <div className={styles.heavyList}>
      {heavy.processes.map((p) => (
        <div key={p.pid} style={{ display: 'contents' }}>
          <span className={styles.heavyCmd} title={p.command || p.name}>
            {shortCommand(p.command) || p.name}
          </span>
          <span className={styles.pm}>{bytes(p.bytes)}</span>
        </div>
      ))}
    </div>
  );
}
