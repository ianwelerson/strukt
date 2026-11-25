import { isFeatureOn } from '@strukt/shared/browser';
import { Meter, Spinner } from '@strukt/ui-kit';
import { useEffect, useRef, useState } from 'react';
import { clsx } from 'clsx';
import { CircleX, GitBranch, Globe, MemoryStick, TriangleAlert } from 'lucide-react';
import { useEditorPool } from '../editor/pool';
import { bytes, levelTone, percent, useGovernor, useHeaviestTerminals } from '../data/governor';
import { usePrefs } from '../data/prefs';
import { useSlots, useStateCounts, type SlotCount } from '../data/counts';
import { useWorkspace } from '../data/workspace';
import { shortUrl, useLiveUrls } from '../data/listening';
import {
  claudeAccount,
  isPlan,
  resetsText,
  tightest,
  useActivity,
  useTodayUsage,
  windowLabel,
} from '../data/activity';
import { useUi } from '../store';
import { StatusDot } from './Avatar';
import { TravelStatusItems } from '../travel/TravelStatus';
import styles from './Shell.module.css';

const usd = (n: number) => `$${n.toFixed(2)}`;

const LANGUAGES: Record<string, string> = {
  typescript: 'TypeScript',
  typescriptreact: 'TypeScript JSX',
  javascript: 'JavaScript',
  javascriptreact: 'JavaScript JSX',
  json: 'JSON',
  jsonc: 'JSON with Comments',
  markdown: 'Markdown',
  css: 'CSS',
  scss: 'SCSS',
  html: 'HTML',
  yaml: 'YAML',
  python: 'Python',
  shellscript: 'Shell Script',
  plaintext: 'Plain Text',
};
/** The name VS Code shows for a language id. */
export const languageName = (id: string): string => LANGUAGES[id] ?? id.charAt(0).toUpperCase() + id.slice(1);

type Installing = { total: number; done: number; current: string | null } | null;

/**
 * Extensions installing in the background (an import from VS Code, the default theme). Says how
 * far, and once they are done, editors opened before them start again so they load them.
 */
export function BackgroundInstalls() {
  const [now, setNow] = useState<Installing>(null);
  const was = useRef<Installing>(null);
  useEffect(() => {
    const api = window.strukt;
    if (!api) return;
    let live = true;
    const read = () =>
      void api
        .query<{ extensions?: Installing; extensionsRevision?: number }>('editor.status')
        .then((st) => {
          if (!live) return;
          const next = st.extensions ?? null;
          // Only editors opened before the last install load again. The first editor opens once
          // the default theme has installed, and reloading it would close what you just opened.
          if (was.current && !next) {
            const pool = useEditorPool.getState();
            if (st.extensionsRevision === undefined) pool.reconnectAll();
            else pool.reloadForExtensions(st.extensionsRevision);
          }
          was.current = next;
          setNow(next);
        })
        .catch(() => {});
    read();
    const t = setInterval(read, 3000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, []);
  if (!now) return null;
  const n = Math.min(now.done + 1, now.total);
  return (
    <span className={styles.installing} title={now.current ? `Installing ${now.current}` : undefined}>
      <Spinner />
      Installing extensions {n} of {now.total}
    </span>
  );
}

/** An update has downloaded: the status bar offers the restart (polled every minute). */
function useUpdateReady(): string | null {
  const [next, setNext] = useState<string | null>(null);
  useEffect(() => {
    const api = window.strukt;
    if (!api?.updates) return;
    let live = true;
    const read = () =>
      void api
        .updates()
        .then((u) => live && setNext(u && u.state === 'ready' ? (u.next ?? 'the update') : null))
        .catch(() => {});
    read();
    const t = setInterval(read, 60_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, []);
  return next;
}

/**
 * Window v3's status bar (ADR 0069). Left: Needs you, then in a space its branch and problems,
 * then the extras (installing, connecting, sample data, queue paused). Right: memory, "N of 4
 * running", the engine and AI today. While the engine is stopped the live numbers read "–".
 */
export function StatusBar() {
  const { spaces, engine, source } = useWorkspace();
  useTodayUsage(source === 'engine');
  const today = useActivity((s) => s.today);
  const memory = useGovernor((s) => s.status.memory);
  const heavy = useHeaviestTerminals();
  const heavySpace = useWorkspace((s) => (heavy ? s.spaces.find((x) => x.id === heavy.spaceId) : undefined));
  const slots = useSlots();
  const counts = useStateCounts();
  const route = useUi((s) => s.route);
  const showCost = usePrefs((s) => s.showCost);
  const features = useUi((s) => s.features);
  const go = useUi((s) => s.go);
  const update = useUpdateReady();
  const space = 'space' in route ? spaces.find((s) => s.id === route.space) : undefined;
  const firstUrl = useLiveUrls(space?.id)[0];
  // What the space's editor would show in VS Code's status bar (hidden in the frame, D4.6).
  const editor = useEditorPool((s) =>
    space && s.active === space.id && s.frames[space.id]?.status === 'ready'
      ? s.editorState[space.id]
      : undefined,
  );
  const activity = isFeatureOn(features, 'activity');
  const down = engine === 'offline' || engine === 'connecting';
  const level = memory.level === 'ok' ? '' : ` (${memory.level})`;
  const running = runningText(counts.working, slots);
  return (
    <footer className={styles.status} aria-label="Status" data-area="status">
      {down ? null : (
        <button
          type="button"
          className={styles.click}
          title="Spaces that need you"
          onClick={() => {
            // Home's Overview holds the Needs you list, whichever Home tab was open last.
            if (isFeatureOn(features, 'home')) useUi.getState().setHomeTab('overview');
            go({ view: isFeatureOn(features, 'home') ? 'home' : 'settings' });
          }}
        >
          <span className={styles.hi}>{counts.needsYou}</span> Needs you
        </button>
      )}
      {space ? (
        <>
          <span title="Branch">
            <GitBranch aria-hidden="true" />
            <span className={clsx(styles.hi, styles.mono)}>{space.branch}</span>
          </span>
          {firstUrl ? (
            <a
              className={clsx(styles.click, styles.sbUrl)}
              href={firstUrl.url}
              target="_blank"
              rel="noreferrer"
              title={`Open ${firstUrl.url}`}
            >
              <Globe aria-hidden="true" />
              <span className={clsx(styles.hi, styles.mono)}>{shortUrl(firstUrl.url)}</span>
            </a>
          ) : null}
          {editor ? (
            <span title="Problems in this space's editor" className={styles.problems}>
              <CircleX aria-hidden="true" />
              <span className={styles.hi}>{editor.problems.errors}</span>
              <TriangleAlert aria-hidden="true" />
              <span className={styles.hi}>{editor.problems.warnings}</span>
            </span>
          ) : null}
          {editor?.cursor ? (
            <span className={styles.sbHide}>
              Ln {editor.cursor.line}, Col {editor.cursor.column}
            </span>
          ) : null}
          {editor?.language ? <span className={styles.sbHide}>{languageName(editor.language)}</span> : null}
        </>
      ) : null}
      <BackgroundInstalls />
      <TravelStatusItems travelOn={isFeatureOn(features, 'travel')} />
      {engine === 'connecting' ? (
        <span className={styles.extra}>
          <Spinner />
          Connecting to the engine
        </span>
      ) : null}
      {slots.queuePaused && !down ? (
        <span className={clsx(styles.extra, styles.extraWarn)}>Queue paused</span>
      ) : null}
      <div className={styles.statusRight}>
        <button
          type="button"
          className={styles.click}
          title={
            heavy && heavySpace
              ? `Free memory on this Mac. Terminals in ${heavySpace.title} use ${bytes(heavy.bytes)}. Opens Activity.`
              : 'Free memory on this Mac. Opens Activity.'
          }
          disabled={!activity}
          onClick={() => go({ view: 'activity' })}
          style={
            memory.level === 'ok' || down ? undefined : { color: `var(--${levelTone(memory.level)}-tx)` }
          }
        >
          {heavy && heavySpace ? (
            <MemoryStick aria-label="Heavy terminals" className={styles.heavyHint} />
          ) : null}
          <span className={styles.sbHide}>Memory</span>
          {down ? null : (
            <span className={styles.sbHide}>
              <Meter value={memory.free} tone={levelTone(memory.level)} size="sm" label="Free memory" />
            </span>
          )}
          <span className={styles.hi}>{down ? '–' : `${percent(memory.free)} free${level}`}</span>
        </button>
        <button
          type="button"
          className={styles.click}
          title={
            slots.pacing
              ? 'Spaces working or setting up, and how many may run at once. Opens Activity.'
              : 'Spaces working or setting up, and how many may run at once. Strukt isn’t pacing work by memory.'
          }
          disabled={!activity}
          onClick={() => go({ view: 'activity' })}
        >
          <span className={styles.hi}>{down ? '–' : running}</span>
          {down ? ' running' : null}
        </button>
        <span
          title={
            engine === 'connected'
              ? 'The engine runs queued work as memory allows'
              : engine === 'browser'
                ? 'This window shows sample data, not your projects'
                : 'Looking for the engine. This fills in by itself once it answers.'
          }
        >
          <StatusDot
            status={engine === 'connected' ? 'done' : engine === 'browser' ? 'review' : 'needs'}
            className={styles.statusDot}
          />
          {engine === 'connected'
            ? 'Engine running'
            : engine === 'browser'
              ? 'Sample data'
              : engine === 'connecting'
                ? 'Connecting'
                : 'Engine stopped'}
        </span>
        {showCost && source !== 'none' ? (
          <AiToday
            cost={down ? null : today.costUsd}
            report={today}
            disabled={!activity}
            onClick={() => go({ view: 'activity' })}
          />
        ) : null}
        {update ? (
          <button
            type="button"
            className={styles.sbChip}
            title={`Restart to install ${update}`}
            onClick={() => void window.strukt?.installUpdate(true)}
          >
            Update ready
          </button>
        ) : null}
      </div>
    </footer>
  );
}

/** "2 of 4 running, pacing off": spaces working or setting up, the one running count. */
export function runningText(running: number, slots: SlotCount): string {
  return [
    `${running} of ${slots.capacity} running`,
    ...(slots.queuePaused ? ['queue paused'] : []),
    ...(slots.pacing ? [] : ['pacing off']),
  ].join(', ');
}

/**
 * AI today, from the same report as Activity: Home, spaces, Code Review and Strukt itself. On a
 * plan it is what the work would cost at API prices (the plan isn't billed per call).
 */
function AiToday({
  cost,
  report,
  disabled,
  onClick,
}: {
  cost: number | null;
  report: Parameters<typeof claudeAccount>[0];
  disabled: boolean;
  onClick: () => void;
}) {
  const account = claudeAccount(report);
  const plan = isPlan(account);
  const w = plan ? tightest(account!.windows) : null;
  const short = w ? `${w.limit.replace(/ limit$/, '')} ${percent(w.used)}` : null;
  const title = [
    'AI today across Home, spaces, Code Review and Strukt itself.',
    plan
      ? `What today's work would cost at API prices. Your Claude plan isn't billed per call.`
      : 'Estimated at API list prices.',
    w
      ? `${windowLabel(w)} ${percent(w.used)} used${w.resetsAt ? `, resets ${resetsText(w.resetsAt)}` : ''}.`
      : null,
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <button type="button" className={styles.click} title={title} disabled={disabled} onClick={onClick}>
      AI<span className={styles.sbHide}> today</span>
      <span className={styles.hi}>
        {cost === null ? '–' : `${plan ? '≈ ' : ''}${usd(cost)}`}
        {short && cost !== null ? <span className={styles.sbHide}>{`, ${short}`}</span> : null}
      </span>
    </button>
  );
}
