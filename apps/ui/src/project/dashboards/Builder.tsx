/**
 * The dashboard builder (D18.7): a panel inside the Dashboards tab with its own conversation
 * about one dashboard. It checks the servers the dashboard needs and adds what is missing with
 * cards, offers dashboards as option cards and follow-ups as chips, shows the plan drawn on
 * sampled rows and builds on confirm, then closes back to the dashboard it made. Its session is
 * its own, so it works while the project chat is busy.
 *
 * Each dashboard keeps its chat, and so does a dashboard being created: closing the panel,
 * leaving the tab or restarting the app keeps it, and opening it again shows the history. Clear
 * chat starts over. A new dashboard's chat becomes the chat of the dashboard it built.
 */
import type { DashboardBuilt } from '@strukt/shared/browser';
import { Button, Dialog, IconButton } from '@strukt/ui-kit';
import { clsx } from 'clsx';
import { ChartColumn, CircleAlert, RotateCcw, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import aiStyles from '../../ai/Ai.module.css';
import { ComposerFrame } from '../../ai/ComposerFrame';
import { chatPicker, Messages, Who } from '../../home/Home';
import { Rich } from '../../home/HomeCards';
import homeStyles from '../../home/Home.module.css';
import type { HomeTimeline } from '../../home/types';
import {
  ChatStoreProvider,
  createChatStore,
  errorText,
  HOME_LIVE_POLL_MS,
  HOME_POLL_MS,
  type HomeStore,
} from '../../home/useHome';
import b from './Builder.module.css';

/** What the builder was opened for: a new dashboard, one from a server, or a change. */
export interface BuilderTarget {
  serverId?: string;
  dashboardId?: string;
  /** The change's title, for the header. */
  title?: string;
  /** A new value each time it is opened from a button. */
  nonce: number;
}

const stores = new Map<string, HomeStore>();
const keyOf = (projectId: string | null, dashboardId: string | null) =>
  `${projectId ?? ''}#${dashboardId ?? 'new'}`;
/**
 * The builder chat of one dashboard, or of a new one (null), in a project or in Home's app
 * dashboards. Kept while the app runs. The engine keeps the conversation itself.
 */
export function builderStore(projectId: string | null, dashboardId: string | null = null): HomeStore {
  const key = keyOf(projectId, dashboardId);
  let store = stores.get(key);
  if (!store) {
    store = createChatStore(projectId, 'builder', dashboardId);
    stores.set(key, store);
  }
  return store;
}

/**
 * Each opening reads the chat first and starts the builder only on a chat with no history (or
 * from a server's Make a dashboard). Kept per opening, so a panel mounted twice for one opening
 * starts it once.
 */
const openings = new Map<string, Promise<void>>();

const bridge = () => (typeof window !== 'undefined' ? window.strukt : undefined);

type Step = 'servers' | 'pick' | 'plan';
/**
 * Where the conversation is, from its cards: servers first, then the pick, then the plan.
 * Opened from one server (its card's Make a dashboard), the server is chosen already: it starts
 * at the pick, unless that server still needs setting up.
 */
export function stepOf(t: HomeTimeline | null, fromServer = false): Step {
  const actions = t?.actions ?? [];
  if (actions.some((a) => a.path === 'dashboardBuilder.build' || a.path === 'dashboardBuilder.change'))
    return 'plan';
  const setupWaiting = actions.some(
    (a) => (a.kind === 'add_server' || a.kind === 'server_secret') && a.status === 'pending',
  );
  if (!setupWaiting && actions.some((a) => a.kind === 'choose')) return 'pick';
  return fromServer && !setupWaiting ? 'pick' : 'servers';
}
const STEPS: { id: Step; label: string }[] = [
  { id: 'servers', label: 'Servers' },
  { id: 'pick', label: 'Pick' },
  { id: 'plan', label: 'Plan' },
];

export function DashboardBuilder({
  projectId,
  target,
  onClose,
  onBuilt,
}: {
  projectId: string | null;
  target: BuilderTarget;
  onClose: () => void;
  /** The dashboard it built or changed: the tab opens it and the panel closes. */
  onBuilt: (dashboardId: string, built: Partial<DashboardBuilt> | null) => void;
}) {
  const dashboardId = target.dashboardId ?? null;
  const store = builderStore(projectId, dashboardId);
  const t = store((s) => s.timeline);
  const error = store((s) => s.error);
  const choice = store((s) => s.choice);
  const confirmed = store((s) => s.confirmed);
  const running = Boolean(t?.running);
  const [shown, setShown] = useState(false);
  const [text, setText] = useState('');
  const [startError, setStartError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [asking, setAsking] = useState(false);
  const [clearing, setClearing] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const seen = useRef(new Set<string>());

  // Slides in on open, and out before it closes.
  useEffect(() => {
    const id = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(id);
  }, []);
  const close = () => {
    setShown(false);
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    setTimeout(onClose, reduce ? 0 : 200);
  };

  const start = async () => {
    const br = bridge();
    if (!br) return;
    await br.write('dashboardChat.start', {
      ...(projectId ? { projectId } : {}),
      ...(target.serverId ? { server: target.serverId } : {}),
      ...(dashboardId ? { dashboardId } : {}),
    });
    await store.getState().load();
  };

  // Opening: the chat's history first. A chat with none starts the builder.
  useEffect(() => {
    if (!bridge()) return;
    const key = `${keyOf(projectId, dashboardId)}:${target.nonce}`;
    let opening = openings.get(key);
    if (!opening) {
      opening = (async () => {
        await store.getState().load();
        const history = store.getState().timeline;
        if (history?.messages.some((m) => m.kind === 'user') && !target.serverId) return;
        await start();
      })();
      openings.set(key, opening);
    }
    let live = true;
    void opening
      .catch((e: unknown) => {
        if (live) setStartError(errorText(e));
      })
      .finally(() => {
        if (!live) return;
        // Cards decided before this opening don't close it again.
        const { timeline, confirmed: last } = store.getState();
        seen.current = new Set([...(timeline?.actions ?? []), ...(last ? [last] : [])].map((a) => a.id));
        setReady(true);
      });
    return () => {
      live = false;
    };
    // Once per opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, dashboardId, target.nonce, store]);

  useEffect(() => {
    const load = store.getState().load;
    void load();
    const timer = setInterval(() => void load(), running ? HOME_LIVE_POLL_MS : HOME_POLL_MS);
    return () => clearInterval(timer);
  }, [store, running]);

  useEffect(() => {
    const el = body.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [t?.messages.length, t?.streaming]);

  // Built or changed: back to the dashboard it made.
  useEffect(() => {
    if (!ready) return;
    for (const a of [...(t?.actions ?? []), ...(confirmed ? [confirmed] : [])]) {
      if (a.status !== 'done' || seen.current.has(a.id)) continue;
      if (a.path !== 'dashboardBuilder.build' && a.path !== 'dashboardBuilder.change') continue;
      seen.current.add(a.id);
      const built = a.result as Partial<DashboardBuilt> | null;
      const id = built?.dashboardId ?? dashboardId;
      if (id) {
        onBuilt(id, built);
        setTimeout(close, 0);
      }
    }
    // Only new results count.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t?.actions, confirmed, ready]);

  const clear = async () => {
    setClearing(true);
    setStartError(null);
    try {
      if ((await store.getState().act('dashboardChat.clear', {})) === undefined) return;
      seen.current = new Set();
      store.setState({ confirmed: null });
      setAsking(false);
      await start();
    } catch (e) {
      setStartError(errorText(e));
    } finally {
      setClearing(false);
    }
  };

  const step = stepOf(t, Boolean(target.serverId));
  const at = STEPS.findIndex((s) => s.id === step);
  const send = async () => {
    const value = text.trim();
    if (!value || running) return;
    setText('');
    if (!(await store.getState().send(value))) setText(value);
  };
  const change = dashboardId !== null;
  const title = change ? `Change ${target.title ?? 'this dashboard'}` : 'New dashboard';
  const talked = Boolean(t?.messages.length);
  const waiting = Boolean(bridge()) && !startError && !error && (!t || (!talked && !ready));

  return (
    <aside className={clsx(b.panel, !shown && b.away)} aria-label="Dashboard builder">
      <div className={b.head}>
        <ChartColumn size={18} aria-hidden />
        <div className={b.title}>
          <b>{title}</b>
          <span>Saves nothing until you confirm</span>
        </div>
        <div className={b.tools}>
          <IconButton
            label="Clear chat"
            icon={<RotateCcw size={15} />}
            disabled={!talked || clearing}
            onClick={() => setAsking(true)}
          />
          <IconButton label="Close the builder" icon={<X size={16} />} onClick={close} />
        </div>
      </div>
      {change ? null : (
        <ol className={b.steps} aria-label="Steps">
          {STEPS.map((s, i) => (
            <li
              key={s.id}
              data-state={i === at ? 'on' : i < at ? 'done' : 'next'}
              aria-current={i === at ? 'step' : undefined}
            >
              {s.label}
            </li>
          ))}
        </ol>
      )}
      <ChatStoreProvider store={store}>
        <div className={b.body} ref={body}>
          {t ? <Messages t={t} /> : null}
          {!bridge() ? (
            <p className={b.thinking}>Open Strukt with its engine to build a dashboard here.</p>
          ) : null}
          {running || waiting ? (
            <div className={clsx(aiStyles.ai, homeStyles.ai)} role="status">
              <Who note="writing" />
              {t?.streaming ? (
                <Rich text={t.streaming} />
              ) : (
                <p className={b.thinking}>{change ? 'Reading the dashboard…' : 'Looking at your servers…'}</p>
              )}
            </div>
          ) : null}
          {startError || error ? (
            <div className={aiStyles.error} role="alert">
              <CircleAlert size={16} aria-hidden />
              {startError ?? error}
            </div>
          ) : null}
        </div>
      </ChatStoreProvider>
      <div className={b.foot}>
        <ComposerFrame
          value={text}
          onChange={setText}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
          label="Message the dashboard builder"
          placeholder={change ? 'Say what to change…' : 'Say what you want to see…'}
          disabled={!bridge()}
          picker={choice ? chatPicker(choice, running, store.getState().act) : null}
          context={t?.context ?? null}
          busy={running}
          canSend={Boolean(text.trim())}
          onSend={() => void send()}
          onStop={() => void store.getState().act('home.stop', {})}
          compact
        />
      </div>
      <Dialog
        open={asking}
        onOpenChange={(o) => {
          if (!o && !clearing) setAsking(false);
        }}
        title="Clear this chat?"
        description={
          change
            ? 'The builder forgets this conversation and starts over. The dashboard stays as it is.'
            : 'The builder forgets this conversation and starts over.'
        }
        footer={
          <>
            <Button variant="ghost" disabled={clearing} onClick={() => setAsking(false)}>
              Keep it
            </Button>
            <Button variant="danger" loading={clearing} onClick={() => void clear()}>
              Clear chat
            </Button>
          </>
        }
      />
    </aside>
  );
}
