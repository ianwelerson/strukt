import { Button, IconButton, Tooltip } from '@strukt/ui-kit';
import { clsx } from 'clsx';
import { Diamond, Plus, SquareTerminal, X } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import styles from './Ai.module.css';
import { ComposerFrame } from './ComposerFrame';
import { TimelineView } from './Timeline';
import type { AskTabData, Entry } from './types';
import { aiBridge } from './useAi';

const errorText = (e: unknown) =>
  e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e);

/** A space's open Ask tabs, polled faster while one is answering. */
export function useAskTabs(spaceId: string) {
  const [tabs, setTabs] = useState<AskTabData[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const list = await aiBridge().query<AskTabData[]>('askTabs.list', { spaceId });
        if (!live) return;
        setTabs(list);
        timer = setTimeout(load, list.some((t) => t.busy) ? 500 : 4000);
      } catch (e) {
        if (live) setError(errorText(e));
      }
    };
    void load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [spaceId, tick]);
  const refresh = useCallback(() => setTick((t) => t + 1), []);
  const open = useCallback(async (): Promise<string | null> => {
    try {
      const tab = await aiBridge().write<AskTabData>('askTabs.open', { spaceId });
      setError(null);
      refresh();
      return tab.id;
    } catch (e) {
      setError(errorText(e));
      return null;
    }
  }, [spaceId, refresh]);
  const close = useCallback(
    async (tabId: string) => {
      try {
        await aiBridge().write('askTabs.close', { tabId });
        refresh();
      } catch (e) {
        setError(errorText(e));
      }
    },
    [refresh],
  );
  return { tabs, error, setError, open, close, refresh };
}
export type AskTabsState = ReturnType<typeof useAskTabs>;

export interface AgentTabsProps {
  agent: string;
  tabs: AskTabData[];
  /** `agent` or an Ask tab's id. */
  current: string;
  onSelect: (tab: string) => void;
  onOpen?: () => void;
  onClose: (tabId: string) => void;
  /** The agent tab's close button (and middle click): hides the AI panel. */
  onHide?: () => void;
  /** Take over the session in a terminal (only when the provider can). */
  onTakeOver?: () => void;
}

/** One tab in the workbench's tab look: label, close button; a middle click closes it too. */
export function Tab({
  id,
  label,
  icon,
  selected,
  closeLabel,
  onSelect,
  onClose,
  onKeyDown,
  drag,
}: {
  id: string;
  label: string;
  icon?: ReactNode;
  selected: boolean;
  closeLabel: string;
  onSelect: () => void;
  onClose?: (() => void) | undefined;
  onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => void;
  /** Ask tabs move by dragging, like editor tabs; the agent's tab stays first. */
  drag?: {
    /** False for a tab others drop onto but that doesn't move itself (the agent's). */
    movable: boolean;
    over: boolean;
    onStart: () => void;
    onOver: () => void;
    onDrop: () => void;
    onEnd: () => void;
  };
}) {
  return (
    <div
      role="tab"
      tabIndex={selected ? 0 : -1}
      aria-selected={selected}
      data-tab={id}
      className={clsx(styles.atab, drag?.over && styles.atabDrop)}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') onSelect();
        else onKeyDown(e);
      }}
      onAuxClick={(e) => {
        if (e.button === 1) onClose?.();
      }}
      {...(drag
        ? {
            draggable: drag.movable,
            onDragStart: (e: DragEvent<HTMLDivElement>) => {
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', label);
              drag.onStart();
            },
            onDragOver: (e: DragEvent<HTMLDivElement>) => {
              e.preventDefault();
              drag.onOver();
            },
            onDrop: (e: DragEvent<HTMLDivElement>) => {
              e.preventDefault();
              drag.onDrop();
            },
            onDragEnd: drag.onEnd,
          }
        : {})}
    >
      {icon}
      <span className={styles.atabLabel}>{label}</span>
      {onClose ? (
        <button
          type="button"
          tabIndex={-1}
          className={styles.atabClose}
          aria-label={closeLabel}
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
        >
          <X size={16} aria-hidden />
        </button>
      ) : null}
    </div>
  );
}

/**
 * The AI panel's tab row, which behaves like the workbench's editor tabs: click or arrow keys
 * to switch (Home and End for the ends), a middle click or the close button to close,
 * drag an Ask tab to move it, the wheel scrolls the row when tabs overflow, and a double-click
 * on the empty row opens a new Ask tab. Then +, and Take over on the right.
 */
export function AgentTabs({
  agent,
  tabs,
  current,
  onSelect,
  onOpen,
  onClose,
  onHide,
  onTakeOver,
}: AgentTabsProps) {
  const [order, setOrder] = useState<string[]>([]);
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const rank = (id: string) => {
    const i = order.indexOf(id);
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  const shown = [...tabs].sort((x, y) => rank(x.id) - rank(y.id));
  const ids = ['agent', ...shown.map((t) => t.id)];
  const canOpen = Boolean(onOpen) && tabs.length < 4;

  const move = (from: string, to: string) => {
    const list = shown.map((t) => t.id).filter((id) => id !== from);
    const at = to === 'agent' ? 0 : list.indexOf(to);
    list.splice(at < 0 ? list.length : at, 0, from);
    setOrder(list);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = ids.indexOf(e.currentTarget.dataset.tab ?? '');
    const next =
      e.key === 'ArrowRight'
        ? ids[(i + 1) % ids.length]
        : e.key === 'ArrowLeft'
          ? ids[(i - 1 + ids.length) % ids.length]
          : e.key === 'Home'
            ? ids[0]
            : e.key === 'End'
              ? ids[ids.length - 1]
              : undefined;
    if (!next) return;
    e.preventDefault();
    onSelect(next);
    e.currentTarget.parentElement?.querySelector<HTMLElement>(`[data-tab="${CSS.escape(next)}"]`)?.focus();
  };
  const dragOf = (id: string) => ({
    movable: id !== 'agent',
    over: over === id && dragging !== null && dragging !== id,
    onStart: () => setDragging(id),
    onOver: () => setOver(id),
    onDrop: () => {
      if (dragging && dragging !== id) move(dragging, id);
      setOver(null);
      setDragging(null);
    },
    onEnd: () => {
      setOver(null);
      setDragging(null);
    },
  });

  return (
    <div
      className={styles.atabs}
      role="tablist"
      aria-label="Agents"
      onWheel={(e) => {
        // Like the workbench's tab row: the wheel scrolls tabs that don't fit.
        const el = e.currentTarget;
        if (el.scrollWidth > el.clientWidth && Math.abs(e.deltaY) > Math.abs(e.deltaX))
          el.scrollLeft += e.deltaY;
      }}
      onDoubleClick={(e) => {
        if (e.target === e.currentTarget && canOpen) onOpen?.();
      }}
    >
      <Tab
        id="agent"
        label={agent}
        icon={<Diamond size={11} fill="currentColor" aria-hidden />}
        selected={current === 'agent'}
        closeLabel="Close the AI panel"
        onSelect={() => onSelect('agent')}
        onClose={onHide}
        onKeyDown={onKeyDown}
        // Dropping an Ask tab on the agent's tab puts it first after it.
        drag={dragOf('agent')}
      />
      {shown.map((t) => (
        <Tab
          key={t.id}
          id={t.id}
          label={t.title}
          selected={current === t.id}
          closeLabel={`Close ${t.title}`}
          onSelect={() => onSelect(t.id)}
          onClose={() => onClose(t.id)}
          onKeyDown={onKeyDown}
          drag={dragOf(t.id)}
        />
      ))}
      {canOpen ? (
        <Tooltip content="New Ask tab: a read-only side conversation">
          <button
            type="button"
            className={clsx(styles.atab, styles.atabPlus)}
            aria-label="New Ask tab"
            onClick={onOpen}
          >
            <Plus size={14} aria-hidden />
          </button>
        </Tooltip>
      ) : null}
      <span
        className={styles.atabsFill}
        aria-hidden
        onDoubleClick={() => canOpen && onOpen?.()}
        onDragOver={(e) => {
          if (dragging) e.preventDefault();
        }}
        onDrop={() => {
          // Dropped past the last tab: it goes to the end.
          if (dragging) setOrder([...shown.map((t) => t.id).filter((id) => id !== dragging), dragging]);
          setDragging(null);
          setOver(null);
        }}
      />
      {onTakeOver ? (
        <span className={styles.atabsRight}>
          <IconButton
            label="Take over in a terminal"
            icon={<SquareTerminal size={14} />}
            onClick={onTakeOver}
          />
        </span>
      ) : null}
    </div>
  );
}

/** Questions and answers as timeline entries, so they look like the conversation. */
function entriesOf(tab: AskTabData): Entry[] {
  const out: Entry[] = [];
  let seq = 0;
  for (const a of tab.asks) {
    out.push({
      seq: ++seq,
      chapterId: '',
      turnId: null,
      kind: 'user',
      text: a.question,
      data: {},
      at: a.askedAt,
    });
    if (a.status === 'done' && a.answer)
      out.push({
        seq: ++seq,
        chapterId: '',
        turnId: null,
        kind: 'assistant',
        text: a.answer,
        data: {},
        at: a.answeredAt ?? a.askedAt,
      });
    if (a.status === 'error')
      out.push({
        seq: ++seq,
        chapterId: '',
        turnId: null,
        kind: 'error',
        text: a.error ?? 'No answer came back.',
        data: {},
        at: a.answeredAt ?? a.askedAt,
      });
  }
  return out;
}

/** One Ask tab: its questions and answers, and a box to ask the next one. */
export function AskTabView({
  tab,
  agent,
  variant,
  onAsked,
}: {
  tab: AskTabData;
  agent: string;
  variant: 'center' | 'panel';
  onAsked: () => void;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; held: boolean } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const entries = entriesOf(tab);
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [entries.length]);

  async function ask(anyway = false) {
    const value = text.trim();
    if (!value || tab.busy) return;
    try {
      const r = await aiBridge().write<{ ask: unknown; warning?: string; held?: string }>('askTabs.ask', {
        tabId: tab.id,
        text: value,
        ...(anyway ? { anyway: true } : {}),
      });
      setError(null);
      if (r.held) {
        setNotice({ text: r.held, held: true });
        return;
      }
      setNotice(r.warning ? { text: r.warning, held: false } : null);
      setText('');
      onAsked();
    } catch (e) {
      setError(errorText(e));
    }
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    void ask();
  }

  return (
    <div
      className={clsx(styles.conversation, variant === 'panel' && styles.panel)}
      data-testid={`ask-tab-${variant}`}
    >
      <div className={styles.top}>
        <span className={styles.askTabNote}>
          A read-only branch of the conversation. {agent} answers here and changes nothing.
        </span>
      </div>
      <div className={styles.msgs} ref={scroller}>
        <TimelineView
          entries={entries}
          live={null}
          agent={agent}
          before={
            !entries.length ? (
              <div className={styles.empty}>
                <h2>Ask on the side</h2>
                <p>
                  Questions here don't reach the main conversation. Ask why something was done, or where
                  something lives.
                </p>
              </div>
            ) : null
          }
        />
        {tab.busy ? (
          <div className={styles.working} role="status" aria-live="polite">
            <span className={styles.spin} aria-hidden />
            <b>Answering</b>
          </div>
        ) : null}
      </div>
      <ComposerFrame
        above={
          <>
            {error ? (
              <div className={styles.error} role="alert" style={{ marginBottom: 'var(--s-4)' }}>
                {error}
              </div>
            ) : null}
            {notice ? (
              <div className={styles.hint} role="status">
                <span className={styles.hintText}>{notice.text}</span>
                {notice.held ? (
                  <Button size="sm" onClick={() => void ask(true)}>
                    Send anyway
                  </Button>
                ) : null}
              </div>
            ) : null}
          </>
        }
        value={text}
        onChange={setText}
        onKeyDown={onKey}
        label={`Ask in ${tab.title}`}
        placeholder={tab.busy ? 'Wait for the answer, then ask the next one.' : 'Ask a question'}
        note="Read-only"
        busy={false}
        canSend={Boolean(text.trim()) && !tab.busy}
        onSend={() => void ask()}
        onStop={() => {}}
        sendLabel="Ask"
      />
    </div>
  );
}
