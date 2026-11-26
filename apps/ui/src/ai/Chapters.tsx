import {
  Button,
  Chip,
  Dialog,
  Field,
  Input,
  Label,
  Menu,
  Meta,
  Pill,
  Textarea,
  Toggle,
  Tooltip,
  type MenuItem,
} from '@strukt/ui-kit';
import {
  Book,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  FileText,
  GitFork,
  Minimize2,
  Pencil,
  Paperclip,
  Plus,
  Search,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import styles from './Ai.module.css';
import { ComposerFrame } from './ComposerFrame';
import type { ChapterInfo } from './types';
import { aiBridge, type AiSession } from './useAi';

const errorText = (e: unknown) =>
  e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e);

/** "Chapter 2: Rounding", or just "Chapter 2" when it has no name of its own. */
export const chapterName = (c: { seq: number; title: string }) =>
  !c.title || c.title === `Chapter ${c.seq}` ? `Chapter ${c.seq}` : `Chapter ${c.seq}: ${c.title}`;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** "Today", "Yesterday" or the date (with its weekday when `weekday`), as a chapter or a day's messages show it. */
export function dayOf(at: number, now = Date.now(), weekday = false) {
  const day = (t: number) => new Date(t).setHours(0, 0, 0, 0);
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return new Date(at).toLocaleDateString([], {
    ...(weekday ? { weekday: 'long' as const } : {}),
    month: 'short',
    day: 'numeric',
  });
}

/**
 * The chapter selector for the conversation's top row, then New chapter (and `extra`) on the
 * right. The menu lists every chapter, newest first, then search and compact.
 */
export function ChapterControls({
  session,
  onNewChapter,
  onSearch,
  extra,
}: {
  session: AiSession;
  onNewChapter: () => void;
  onSearch: () => void;
  /** More buttons after New chapter, e.g. Open editor. */
  extra?: ReactNode;
}) {
  const t = session.timeline;
  const [renaming, setRenaming] = useState(false);
  if (!t) return null;
  const open = t.chapters.find((c) => c.status === 'open');
  const shown = t.chapter;
  const busy = t.live.status !== 'idle';
  const items: MenuItem[] = [
    ...[...t.chapters].reverse().map((c) => ({
      label: c.title || `Chapter ${c.seq}`,
      icon: <>{c.seq}</>,
      description:
        c.status === 'open' ? (
          'Current, live session'
        ) : (
          <Meta>
            {dayOf(c.endedAt ?? c.startedAt)}
            {plural(c.turns, 'turn')}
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
      onSelect: () => session.viewChapter(c.status === 'open' ? null : c.id),
    })),
    {
      label: 'New chapter',
      icon: <Plus size={14} aria-hidden />,
      onSelect: onNewChapter,
      disabled: busy || !open,
      separatorBefore: true,
    },
    ...(shown
      ? [
          {
            label: 'Rename this chapter',
            icon: <Pencil size={14} aria-hidden />,
            onSelect: () => setRenaming(true),
          },
        ]
      : []),
    {
      label: 'Search chapters',
      icon: <Search size={14} aria-hidden />,
      onSelect: onSearch,
    },
    ...(t.live.capabilities.compact && open
      ? [
          {
            label: t.live.compactPending ? 'Compact after this turn' : 'Compact the context now',
            icon: <Minimize2 size={14} aria-hidden />,
            onSelect: () => void session.compact(),
            disabled: t.live.compactPending,
          },
        ]
      : []),
  ];
  return (
    <>
      <Menu
        width={380}
        heading="Chapters"
        trigger={
          <button type="button" className={styles.chsel} aria-label="Chapters">
            <Book aria-hidden />
            <span>{shown ? chapterName(shown) : 'Chapter 1'}</span>
            <ChevronDown aria-hidden />
          </button>
        }
        items={items}
      />
      <div className={styles.right}>
        <Tooltip content="New chapter">
          <Button
            size="sm"
            variant="ghost"
            icon={<Plus size={14} />}
            aria-label="New chapter"
            onClick={onNewChapter}
            disabled={busy || !open}
          >
            <span className={styles.btnText}>New chapter</span>
          </Button>
        </Tooltip>
        {extra}
      </div>
      {renaming && shown ? <RenameChapter chapter={shown} onClose={() => setRenaming(false)} /> : null}
    </>
  );
}

/** Names a chapter yourself. Strukt names a new one from its first exchange; yours stays. */
function RenameChapter({
  chapter,
  onClose,
}: {
  chapter: { id: string; seq: number; title: string };
  onClose: () => void;
}) {
  const [title, setTitle] = useState(chapter.title === `Chapter ${chapter.seq}` ? '' : chapter.title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    setBusy(true);
    setError(null);
    try {
      await aiBridge().write('chapters.rename', { chapterId: chapter.id, title: title.trim() });
      onClose();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={`Rename chapter ${chapter.seq}`}
      description="Leave it empty to go back to its number."
      footer={
        <>
          <span style={{ flex: 1 }} />
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={() => void save()}>
            Save name
          </Button>
        </>
      }
    >
      <Input
        autoFocus
        value={title}
        maxLength={80}
        placeholder={`Chapter ${chapter.seq}`}
        aria-label="Chapter name"
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && void save()}
      />
      {error ? <p className={styles.err}>{error}</p> : null}
    </Dialog>
  );
}

/** The chapter before the current one: what it settled, and ways to read or reuse it. */
export function ClosedChapterCard({
  chapter,
  onRead,
  onUseAsSource,
}: {
  chapter: ChapterInfo;
  onRead: () => void;
  onUseAsSource: (text: string) => void;
}) {
  const lines = (chapter.summary ?? '')
    .split('\n')
    .map((l) => l.replace(/^\s*[-*]\s*/, '').trim())
    .filter(Boolean);
  return (
    <section className={styles.chapter} aria-label={chapterName(chapter)}>
      <div className={styles.chHead}>
        <Book size={16} aria-hidden />
        <b title={chapterName(chapter)}>{chapterName(chapter)}</b>
        <small>
          <Meta>
            {dayOf(chapter.endedAt ?? chapter.startedAt)}
            {plural(chapter.turns, 'turn')}
          </Meta>
        </small>
      </div>
      <div className={styles.chBody}>
        {lines.length ? (
          <ul>
            {lines.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
        ) : null}
        <div className={styles.chActions}>
          <Tooltip content="Read it">
            <Button size="sm" icon={<FileText size={14} />} aria-label="Read it" onClick={onRead}>
              <span className={styles.btnText}>Read it</span>
            </Button>
          </Tooltip>
          <Tooltip content="Ask about it">
            <Button
              size="sm"
              icon={<CircleHelp size={14} />}
              aria-label="Ask about it"
              onClick={onRead}
              disabled={!chapter.canAsk}
            >
              <span className={styles.btnText}>Ask about it</span>
            </Button>
          </Tooltip>
          {chapter.summary ? (
            <Tooltip content="Use as source">
              <Button
                size="sm"
                icon={<Paperclip size={14} />}
                aria-label="Use as source"
                onClick={() =>
                  onUseAsSource(`From chapter ${chapter.seq}, ${chapter.title}:\n${chapter.summary}\n\n`)
                }
              >
                <span className={styles.btnText}>Use as source</span>
              </Button>
            </Tooltip>
          ) : null}
        </div>
      </div>
    </section>
  );
}

/** Start a new chapter: review the handover the small model drafted, then start fresh. */
export function NewChapterDialog({
  spaceId,
  spaceTitle,
  next,
  onClose,
  onStarted,
  onSpunOff,
}: {
  spaceId: string;
  spaceTitle: string;
  next: number;
  onClose: () => void;
  onStarted: () => void;
  /** Opens the space a spin-off made. */
  onSpunOff?: (spaceId: string) => void;
}) {
  const [title, setTitle] = useState('');
  const [handover, setHandover] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const [drafting, setDrafting] = useState(true);
  const [carry, setCarry] = useState(false);
  const [notes, setNotes] = useState(true);
  const [todos, setTodos] = useState(true);
  const [starting, setStarting] = useState(false);
  const [spinning, setSpinning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    aiBridge()
      .write<{ handover: string; note?: string }>('chapters.draftHandover', { spaceId })
      .then((d) => {
        if (!live) return;
        setHandover(d.handover);
        setNote(d.note ?? null);
      })
      .catch((e: unknown) => live && setError(errorText(e)))
      .finally(() => live && setDrafting(false));
    return () => {
      live = false;
    };
  }, [spaceId]);

  async function start() {
    setStarting(true);
    try {
      await aiBridge().write('chapters.start', {
        spaceId,
        handover,
        ...(title.trim() ? { title: title.trim() } : {}),
        ...(carry ? { carryLastMessages: true } : {}),
        carryNotes: notes,
        carryTodos: todos,
      });
      onStarted();
    } catch (e) {
      setError(errorText(e));
      setStarting(false);
    }
  }

  /** The handover becomes a new space's brief, stacked on this one; this chapter goes on. */
  async function spinOff() {
    setSpinning(true);
    try {
      const space = await aiBridge().write<{ id: string }>('spaces.spinOff', {
        spaceId,
        title: title.trim() || `${spaceTitle}: next step`,
        handover,
      });
      onSpunOff?.(space.id);
      onClose();
    } catch (e) {
      setError(errorText(e));
      setSpinning(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      width={560}
      title={`Start a new chapter in "${spaceTitle}"`}
      description={`The AI starts a fresh session with a short handover instead of the whole conversation. Chapter ${next - 1} stays here, readable and searchable.`}
      footer={
        <>
          <Button
            variant="ghost"
            icon={<GitFork size={14} />}
            loading={spinning}
            disabled={drafting || starting || !handover.trim()}
            onClick={() => void spinOff()}
            className={styles.footLeft}
          >
            Spin off a new space instead
          </Button>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            loading={starting}
            disabled={drafting || !handover.trim()}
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
            aria-describedby={ids.describedBy}
            value={title}
            placeholder={`Chapter ${next}`}
            onChange={(e) => setTitle(e.target.value)}
          />
        )}
      </Field>
      <Field
        label="Handover, written by the AI. You can edit it."
        {...(note ? { hint: note } : {})}
        {...(error ? { error } : {})}
      >
        {(ids) => (
          <Textarea
            id={ids.id}
            aria-describedby={ids.describedBy}
            aria-invalid={ids.invalid || undefined}
            rows={9}
            value={drafting ? '' : handover}
            placeholder={drafting ? 'Writing the handover…' : ''}
            disabled={drafting}
            onChange={(e) => setHandover(e.target.value)}
          />
        )}
      </Field>
      <div className={styles.carryOpts}>
        <Label>Also carry over</Label>
        <Toggle checked={notes} onChange={setNotes} label="Space notes: the brief, scope and decisions" />
        <Toggle checked={todos} onChange={setTodos} label="Open to-dos and questions" />
        <Toggle checked={carry} onChange={setCarry} label="Last 5 messages word for word" />
      </div>
    </Dialog>
  );
}

interface Ask {
  id: string;
  question: string;
  answer: string;
  status: 'running' | 'done' | 'error';
  error: string | null;
}

/** Under a closed chapter: ask about it (a read-only copy answers) or use it as a source. */
export function AskPanel({
  chapter,
  onUseAsSource,
}: {
  chapter: ChapterInfo;
  onUseAsSource: (text: string) => void;
}) {
  const [asks, setAsks] = useState<Ask[]>([]);
  const [question, setQuestion] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const running = asks.some((a) => a.status === 'running');

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const list = await aiBridge().query<Ask[]>('chapters.asks', { chapterId: chapter.id });
        if (!live) return;
        setAsks(list);
        if (list.some((a) => a.status === 'running')) timer = setTimeout(load, 400);
      } catch (e) {
        if (live) setError(errorText(e));
      }
    };
    void load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [chapter.id, tick]);

  async function ask() {
    const q = question.trim();
    if (!q) return;
    try {
      await aiBridge().write('chapters.ask', { chapterId: chapter.id, question: q });
      setQuestion('');
      setError(null);
      setTick((t) => t + 1);
    } catch (e) {
      setError(errorText(e));
    }
  }

  const source = chapter.summary ?? chapter.handover ?? '';
  return (
    <ComposerFrame
      above={
        <>
          {asks.length ? (
            <div className={styles.asks} aria-label={`Questions about chapter ${chapter.seq}`}>
              {asks.map((a) => (
                <div key={a.id} className={styles.askItem}>
                  <b>{a.question}</b>
                  <p>
                    {a.status === 'running'
                      ? 'Reading the chapter…'
                      : a.status === 'error'
                        ? a.error
                        : a.answer}
                  </p>
                </div>
              ))}
            </div>
          ) : null}
          {error ? (
            <div className={styles.error} role="alert" style={{ marginBottom: 'var(--s-4)' }}>
              {error}
            </div>
          ) : null}
        </>
      }
      value={question}
      onChange={setQuestion}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          void ask();
        }
      }}
      label={`Ask about chapter ${chapter.seq}`}
      placeholder={
        chapter.canAsk
          ? `Ask about chapter ${chapter.seq}. A read-only copy answers. The current chapter isn't touched.`
          : 'This chapter had no conversation to ask about.'
      }
      disabled={!chapter.canAsk}
      tools={
        source ? (
          <Chip
            asButton
            icon={<Paperclip />}
            onClick={() => onUseAsSource(`From chapter ${chapter.seq}, ${chapter.title}:\n${source}\n\n`)}
          >
            Use as source
          </Chip>
        ) : null
      }
      busy={false}
      canSend={Boolean(question.trim()) && !running}
      onSend={() => void ask()}
      onStop={() => {}}
      sendLabel="Ask"
    />
  );
}

interface Hit {
  chapterId: string;
  seq: number;
  title: string;
  snippet: string;
}

/** Finds what was said in this space's chapters. */
export function SearchChaptersDialog({
  spaceId,
  onClose,
  onOpen,
}: {
  spaceId: string;
  onClose: () => void;
  onOpen: (chapterId: string) => void;
}) {
  const [text, setText] = useState('');
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function search() {
    if (!text.trim()) return;
    try {
      setHits(await aiBridge().query<Hit[]>('chapters.search', { spaceId, text }));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Search chapters" width={560}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void search();
        }}
        style={{ display: 'flex', gap: 8 }}
      >
        <Input aria-label="Words to find" value={text} onChange={(e) => setText(e.target.value)} autoFocus />
        <Button type="submit" variant="primary">
          Search
        </Button>
      </form>
      {error ? <p role="alert">{error}</p> : null}
      {hits ? (
        hits.length ? (
          <ul className={styles.hits}>
            {hits.map((h, i) => (
              <li key={`${h.chapterId}-${i}`}>
                <button type="button" className={styles.hit} onClick={() => onOpen(h.chapterId)}>
                  <Label>{chapterName(h)}</Label>
                  <span>{h.snippet.replace(/\[|\]/g, '')}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p style={{ color: 'var(--fg-lo)' }}>Nothing in this space's chapters matches.</p>
        )
      ) : null}
    </Dialog>
  );
}
