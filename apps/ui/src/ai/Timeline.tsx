import { isAgentErrorCode } from '@strukt/shared/browser';
import { Button, Dialog, IconButton, Label, Meta, ServiceLogo } from '@strukt/ui-kit';
import { clsx } from 'clsx';
import { ChevronDown, ChevronRight, CircleAlert, Pencil, Sparkles } from 'lucide-react';
import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import styles from './Ai.module.css';
import { FileLink, FileLinksContext, Markdown, type FileLinks } from './Markdown';
import { InboxCardView, type CardHandlers } from './InboxCards';
import { needsSignIn, SignInFix } from './SignInFix';
import type { Entry, InboxCardData, Live, StepDiff } from './types';

/** An agent's message: markdown (lists, code blocks, tables, links). */
export function RichText({ text }: { text: string }) {
  return <Markdown text={text} />;
}

/** "now", "18m ago", "3h ago", or the time for older messages. */
export function ago(at: number, now = Date.now()) {
  const m = Math.floor((now - at) / 60_000);
  if (m < 1) return 'now';
  if (m < 60) return `${m}m ago`;
  if (m < 24 * 60) return `${Math.floor(m / 60)}h ago`;
  return new Date(at).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/** Who wrote a message: the agent's logo (Claude's mark for Claude), its name and when. */
function Who({ label, at }: { label: string; at?: number }) {
  return (
    <div className={styles.who}>
      <ServiceLogo name={label} size={18} decorative />
      <span>{label}</span>
      <span>{at === undefined ? 'now' : ago(at)}</span>
    </div>
  );
}

type Item =
  | { kind: 'entry'; entry: Entry }
  | { kind: 'work'; steps: Entry[]; key: number }
  | { kind: 'card'; card: InboxCardData }
  /** An earlier attempt (D22.1): what came after a message you edited, folded. */
  | { kind: 'attempt'; mark: number; entries: Entry[] };

/** What a rollback mark folds (D22.1): entries `from` to `to`, and the files those turns wrote. */
export interface RollbackMark {
  from: number;
  to: number;
  /** Files the attempt's turns wrote (up to 50), and how many in all. */
  files: string[];
  fileCount: number;
}

/** The rollback mark an entry carries, when it is one. */
export function rollbackOf(e: Entry): RollbackMark | null {
  const r = e.data.rollback as Partial<RollbackMark> | undefined;
  if (!r || typeof r.from !== 'number' || typeof r.to !== 'number') return null;
  return {
    from: r.from,
    to: r.to,
    files: Array.isArray(r.files) ? r.files.filter((f): f is string => typeof f === 'string') : [],
    fileCount: typeof r.fileCount === 'number' ? r.fileCount : 0,
  };
}

/**
 * The earlier attempt each entry belongs to, by the seq of its mark: the outermost one, since an
 * edit before an earlier attempt folds that attempt too.
 */
export function attemptOf(entries: Entry[]): Map<number, number> {
  const marks = entries.flatMap((e) => {
    const r = rollbackOf(e);
    return r ? [{ seq: e.seq, ...r }] : [];
  });
  const out = new Map<number, number>();
  if (!marks.length) return out;
  for (const e of entries) {
    let best: (typeof marks)[number] | undefined;
    for (const m of marks)
      if (m.seq !== e.seq && e.seq >= m.from && e.seq <= m.to && (!best || m.from < best.from)) best = m;
    if (best) out.set(e.seq, best.seq);
  }
  return out;
}

/** Steps fold into the work between messages: tool calls, their results and the reasoning. */
const isStep = (e: Entry) => e.kind === 'tool_use' || e.kind === 'tool_result' || e.kind === 'reasoning';

/**
 * Tool calls and reasoning between messages fold into one "Show the work" row. Inbox cards sit
 * where they were made: a question by its entry, an approval among the steps it interrupted.
 */
function group(entries: Entry[], cards: InboxCardData[]): Item[] {
  const items: Item[] = [];
  const folded = attemptOf(entries);
  const attempts = new Map<number, Extract<Item, { kind: 'attempt' }>>();
  const byRef = new Map(cards.filter((c) => c.ref).map((c) => [c.ref!, c]));
  const loose = cards.filter((c) => !c.ref).sort((a, b) => a.createdAt - b.createdAt);
  const flushUntil = (at: number) => {
    while (loose.length && loose[0]!.createdAt <= at) items.push({ kind: 'card', card: loose.shift()! });
  };
  for (const e of entries) {
    const mark = folded.get(e.seq);
    if (mark !== undefined) {
      let attempt = attempts.get(mark);
      if (!attempt) {
        attempt = { kind: 'attempt', mark, entries: [] };
        attempts.set(mark, attempt);
        items.push(attempt);
      }
      attempt.entries.push(e);
      continue;
    }
    flushUntil(e.at);
    if (e.kind === 'ask') {
      // A question shows as its card once the card is released (held ones wait for the turn).
      const card = byRef.get(String(e.data.id ?? ''));
      if (card) items.push({ kind: 'card', card });
      else if (!cards.length) items.push({ kind: 'entry', entry: e });
      continue;
    }
    if (isStep(e)) {
      const last = items.at(-1);
      if (last?.kind === 'work') last.steps.push(e);
      else items.push({ kind: 'work', steps: [e], key: e.seq });
    } else items.push({ kind: 'entry', entry: e });
  }
  flushUntil(Number.POSITIVE_INFINITY);
  return items;
}

/** A space's file a step names: its own (relative to the space), never one outside it. */
export function stepFile(e: Entry): string | undefined {
  const file = e.data.file;
  if (typeof file !== 'string' || !file || file.startsWith('/') || file.split('/').includes('..'))
    return undefined;
  return file;
}

/**
 * A step's words beside its file link: the verb alone ("Read"), since the link names the file.
 * The step's text may carry the path whole or cut short ("Edit app/routes/prici…").
 */
export function stepVerb(text: string, file: string | undefined): string {
  if (!file) return text;
  const rest = text.includes(file) ? text.replace(file, '').trim() : '';
  return rest || text.split(/\s+/)[0] || text;
}

/** The diff an edit step carries, when it is well formed. */
function diffOf(e: Entry): StepDiff | null {
  const d = e.data.diff as Partial<StepDiff> | undefined;
  if (!d || typeof d.added !== 'number' || typeof d.removed !== 'number' || !Array.isArray(d.hunks))
    return null;
  return d as StepDiff;
}

const lines = (text: string) => (text ? text.replace(/\n$/, '').split('\n') : []);

/** One span of an edit: the lines it keeps around the change, then removed and added lines. */
function hunkRows(h: { old: string; new: string }) {
  const a = lines(h.old);
  const b = lines(h.new);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end])
    end++;
  const keep = 2;
  return [
    ...a.slice(Math.max(0, start - keep), start).map((t) => ({ sign: ' ', t })),
    ...a.slice(start, a.length - end).map((t) => ({ sign: '−', t })),
    ...b.slice(start, b.length - end).map((t) => ({ sign: '+', t })),
    ...a.slice(a.length - end, a.length - end + keep).map((t) => ({ sign: ' ', t })),
  ];
}

function StepDiffView({ diff }: { diff: StepDiff }) {
  return (
    <div className={styles.stepDiff}>
      {diff.hunks.map((h, i) => (
        <div key={i} className={styles.stepHunk}>
          {hunkRows(h).map((r, j) => (
            <div key={j} className={r.sign === '−' ? styles.dDel : r.sign === '+' ? styles.dAdd : undefined}>
              {r.sign} {r.t}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

interface StepContext {
  failed: Set<string>;
  results: Map<string, string | undefined>;
  /** Steps a subagent ran, by the call that started it. */
  nested: Map<string, Entry[]>;
  /** What each call returned, by its id: shown under the step while the turn runs. */
  outputs?: Map<string, string>;
}

/** The first line of what a call returned, and how many lines follow it. */
export function shortResult(output: string): { line: string; more: number } | null {
  const all = output
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (!all.length) return null;
  const line = all[0]!.length > 160 ? `${all[0]!.slice(0, 159)}…` : all[0]!;
  return { line, more: all.length - 1 };
}

/** What the steps between two messages need to show: failures, results, nesting. */
function stepContext(steps: Entry[], withOutputs = false): StepContext & { shown: Entry[] } {
  const ids = new Set(steps.filter((s) => s.kind === 'tool_use').map((s) => String(s.data.id)));
  // A subagent's steps nest under the call that started it, when that call is in this fold.
  const nestedHere = (s: Entry) => typeof s.data.parentId === 'string' && ids.has(s.data.parentId);
  const results = steps.filter((s) => s.kind === 'tool_result');
  const ctx: StepContext & { shown: Entry[] } = {
    shown: steps.filter((s) => (s.kind === 'tool_use' || s.kind === 'reasoning') && !nestedHere(s)),
    failed: new Set(results.filter((s) => s.data.ok === false).map((s) => String(s.data.toolUseId))),
    results: new Map(results.map((s) => [String(s.data.toolUseId), stepFile(s)])),
    nested: new Map(),
    ...(withOutputs ? { outputs: new Map(results.map((s) => [String(s.data.toolUseId), s.text])) } : {}),
  };
  for (const s of steps) {
    if (s.kind === 'tool_result' || !nestedHere(s)) continue;
    const parent = String(s.data.parentId);
    const list = ctx.nested.get(parent) ?? [];
    list.push(s);
    ctx.nested.set(parent, list);
  }
  return ctx;
}

/** One step in the fold: a call with its files, its diff and a subagent's steps, or a thought. */
function Step({ step, ctx }: { step: Entry; ctx: StepContext }) {
  const [showDiff, setShowDiff] = useState(false);
  if (step.kind === 'reasoning')
    return (
      <li className={styles.thought}>
        <p>{step.text}</p>
      </li>
    );
  const id = String(step.data.id);
  const file = stepFile(step);
  const result = ctx.results.get(id);
  const diff = diffOf(step);
  const children = ctx.nested.get(id) ?? [];
  const row = (
    <>
      <span>{stepVerb(step.text, file)}</span>
      {file ? <FileLink path={file} /> : null}
      {result && result !== file ? <FileLink path={result} /> : null}
      {diff ? (
        <button
          type="button"
          className={styles.stepCounts}
          aria-expanded={showDiff}
          aria-label={`${showDiff ? 'Hide' : 'Show'} the change: ${diff.added} added, ${diff.removed} removed`}
          onClick={() => setShowDiff(!showDiff)}
        >
          <span className={styles.add}>+{diff.added}</span>{' '}
          <span className={styles.del}>−{diff.removed}</span>
        </button>
      ) : null}
    </>
  );
  const bad = ctx.failed.has(id) ? styles.stepBad : undefined;
  // One shape whatever it shows, so opening the diff keeps focus on its button.
  const calls = children.filter((c) => c.kind === 'tool_use').length;
  const output = ctx.outputs?.get(id);
  const short = output === undefined ? null : shortResult(output);
  const running = ctx.outputs !== undefined && output === undefined;
  return (
    <li className={styles.stepWith}>
      <div className={clsx(styles.stepRow, bad)}>
        {ctx.outputs ? (
          running ? (
            <span className={styles.stepSpin} role="img" aria-label="Running" />
          ) : (
            <span className={clsx(styles.stepMark, bad ? styles.stepMarkBad : undefined)} aria-hidden />
          )
        ) : null}
        {row}
      </div>
      {short ? (
        <div className={clsx(styles.stepOut, bad)}>
          <span>{short.line}</span>
          {short.more ? (
            <small>
              +{short.more} {short.more === 1 ? 'line' : 'lines'}
            </small>
          ) : null}
        </div>
      ) : null}
      {showDiff && diff ? <StepDiffView diff={diff} /> : null}
      {children.length ? (
        <div className={styles.subagent}>
          <Label>Subagent{calls ? ` (${calls} ${calls === 1 ? 'step' : 'steps'})` : ''}</Label>
          <ul className={styles.steps}>
            {children.map((c) => (
              <Step key={c.seq} step={c} ctx={ctx} />
            ))}
          </ul>
        </div>
      ) : null}
    </li>
  );
}

function WorkFold({ steps }: { steps: Entry[] }) {
  const [open, setOpen] = useState(false);
  const ctx = stepContext(steps);
  const { shown } = ctx;
  const calls = shown.filter((s) => s.kind === 'tool_use');
  if (!shown.length) return null;
  const took = steps.length > 1 ? steps.at(-1)!.at - steps[0]!.at : 0;
  const facts = [
    calls.length ? `${calls.length} ${calls.length === 1 ? 'step' : 'steps'}` : null,
    took >= 1000 ? elapsed(took) : null,
  ].filter(Boolean);
  const what = `${calls.length ? 'the work' : 'the reasoning'}${facts.length ? ` (${facts.join(', ')})` : ''}`;
  return (
    <div>
      <button type="button" className={styles.fold} aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
        {open ? 'Hide' : 'Show'} {what}
      </button>
      {open ? (
        <ul className={styles.steps}>
          {shown.map((c) => (
            <Step key={c.seq} step={c} ctx={ctx} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function Ask({ entry, onAnswer }: { entry: Entry; onAnswer?: (text: string) => void }) {
  const options = (entry.data.options as { label: string; description?: string }[] | undefined) ?? [];
  return (
    <div className={styles.ask}>
      <Label className={styles.askLabel}>
        <Meta>
          Question
          {'needs you'}
        </Meta>
      </Label>
      <h3>{entry.text}</h3>
      {options.map((o, i) => (
        <button
          key={o.label}
          type="button"
          className={styles.opt}
          onClick={() => onAnswer?.(o.label)}
          disabled={!onAnswer}
        >
          <span className={styles.optNum}>{i + 1}</span>
          <span>
            <b>{o.label}</b>
            {o.description ? <small>{o.description}</small> : null}
          </span>
        </button>
      ))}
    </div>
  );
}

/** The earlier attempt, folded: still readable, never sent again. */
function AttemptFold({ count, children }: { count: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={styles.attempt}>
      <button type="button" className={styles.fold} aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
        {open ? 'Hide' : 'Show'} the earlier attempt ({count} {count === 1 ? 'message' : 'messages'})
      </button>
      {open ? <div className={styles.attemptIn}>{children}</div> : null}
    </div>
  );
}

/** "turn 4", or "turns 4 to 6" when the attempt spans several. */
export const turnsLabel = ({ first, last }: { first: number; last: number }) =>
  first === last ? `turn ${first}` : `turns ${first} to ${last}`;

/** The turn numbers an earlier attempt spans: your messages in the chapter, counted from 1. */
export function attemptTurns(entries: Entry[], mark: RollbackMark): { first: number; last: number } {
  const yours = entries.filter((e) => e.kind === 'user' && e.turnId);
  const first = yours.filter((e) => e.seq < mark.from).length + 1;
  const last = Math.max(first, yours.filter((e) => e.seq <= mark.to).length);
  return { first, last };
}

/** How long Undo stays after Revert these turns' changes. */
export const REVERT_UNDO_MS = 10_000;

/**
 * Under an earlier attempt: files stay as they are, and when its turns changed some, Revert
 * these turns' changes puts back what the AI changed (D22.1). Nothing reverts by itself. It asks
 * first, naming each file, and Undo stays for 10 s after.
 */
function RollbackCard({
  mark,
  turns,
  reverted,
  onRevert,
  onUndo,
}: {
  mark: RollbackMark;
  turns: { first: number; last: number };
  reverted: boolean;
  onRevert?: () => Promise<number | null | void>;
  onUndo?: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  // Until when Undo is offered, after you reverted from here.
  const [undoUntil, setUndoUntil] = useState<number | null>(null);
  useEffect(() => {
    if (!undoUntil) return;
    const t = setTimeout(() => setUndoUntil(null), Math.max(0, undoUntil - Date.now()));
    return () => clearTimeout(t);
  }, [undoUntil]);
  const files = mark.fileCount;
  const label = turnsLabel(turns);
  const Label = label[0]!.toUpperCase() + label.slice(1);
  const more = files - mark.files.length;
  if (undoUntil && onUndo)
    return (
      <div className={styles.rollback} data-testid="rollback">
        <span role="status">Reverted the AI&apos;s changes from {label}. Undo stays for 10 s.</span>
        <Button
          size="sm"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await onUndo();
              setUndoUntil(null);
            } finally {
              setBusy(false);
            }
          }}
        >
          Undo
        </Button>
      </div>
    );
  return (
    <div className={styles.rollback} data-testid="rollback">
      <span>
        You edited a message.{' '}
        {files && !reverted
          ? `The earlier attempt changed ${files} ${files === 1 ? 'file' : 'files'}. They stay as they are.`
          : 'Files stay as they are.'}
      </span>
      {files && !reverted && onRevert ? (
        <>
          <Button size="sm" disabled={busy} aria-haspopup="dialog" onClick={() => setAsking(true)}>
            Revert these turns' changes…
          </Button>
          <Dialog
            open={asking}
            onOpenChange={setAsking}
            title={`Revert the AI's changes from ${label}?`}
            description={`These go back to how they were before ${label}. Your own edits and the changes from later turns stay.`}
            footer={
              <>
                <Button onClick={() => setAsking(false)}>Cancel</Button>
                <Button
                  variant="danger"
                  loading={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      const until = await onRevert();
                      setAsking(false);
                      if (onUndo)
                        setUndoUntil(typeof until === 'number' ? until : Date.now() + REVERT_UNDO_MS);
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Revert {label}
                </Button>
              </>
            }
          >
            <div className={styles.revertFlow}>
              {mark.files.length ? (
                <ul className={styles.revertList} aria-label="Files">
                  {mark.files.map((f) => (
                    <li key={f} className={styles.revertItem}>
                      <code className={styles.revertPath} title={f}>
                        {f}
                      </code>
                      <span className={styles.revertMeta}>{Label} lines only</span>
                    </li>
                  ))}
                  {more > 0 ? (
                    <li className={styles.revertItem}>
                      <span className={styles.revertMeta}>
                        and {more} more {more === 1 ? 'file' : 'files'}
                      </span>
                    </li>
                  ) : null}
                </ul>
              ) : null}
              {onUndo ? <p className={styles.revertMeta}>You can undo for 10 s after.</p> : null}
            </div>
          </Dialog>
        </>
      ) : null}
    </div>
  );
}

/** Your message, with Edit when it can be sent again from where it was (D22.1). */
function UserMessage({
  entry,
  onEdit,
}: {
  entry: Entry;
  onEdit?: ((seq: number, text: string) => Promise<boolean>) | undefined;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const canEdit = Boolean(onEdit && entry.turnId && !entry.data.now);
  if (editing !== null && onEdit) {
    const send = async () => {
      const text = editing.trim();
      if (!text || sending) return;
      setSending(true);
      const ok = await onEdit(entry.seq, text);
      setSending(false);
      if (ok) setEditing(null);
    };
    const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Escape') setEditing(null);
      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault();
        void send();
      }
    };
    return (
      <div className={styles.userEdit}>
        <textarea
          aria-label="Edit your message"
          value={editing}
          autoFocus
          onChange={(e) => setEditing(e.target.value)}
          onKeyDown={onKey}
        />
        <div className={styles.userEditBar}>
          <span>What came after folds into the earlier attempt. Files stay as they are.</span>
          <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={!editing.trim() || sending}
            onClick={() => void send()}
          >
            Send again
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className={styles.userWrap}>
      {canEdit ? (
        <IconButton
          label="Edit and resend"
          icon={<Pencil size={13} />}
          className={styles.userEditBtn}
          onClick={() => setEditing(entry.text)}
        />
      ) : null}
      <div className={styles.user}>
        {entry.text}
        {entry.data.now ? <small>Sent into the running turn</small> : null}
      </div>
    </div>
  );
}

const LAST_MESSAGES = 'Last messages, word for word:';

export function HandoverCard({ seq, handover }: { seq: number; handover: string }) {
  const cut = handover.indexOf(LAST_MESSAGES);
  const carried = cut >= 0;
  const lines = (carried ? handover.slice(0, cut) : handover)
    .split('\n')
    .map((l) => l.replace(/^\s*[-*]\s*/, '').trim())
    .filter(Boolean);
  return (
    <div className={styles.carry}>
      <Label className={styles.carryLabel}>Carried into chapter {seq}</Label>
      <ul>
        {lines.map((l, i) => (
          <li key={i}>{l}</li>
        ))}
      </ul>
      {carried ? <span className={styles.note}>The last messages were carried word for word.</span> : null}
      <span className={styles.note}>
        Chapter {seq - 1} is kept in full. Read it or ask about it from the chapter menu.
      </span>
    </div>
  );
}

function elapsed(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

/**
 * Spinner, the last step and how long the turn has run. It opens to the steps of this turn as
 * they happen: each call with its file or command and the first line of what it returned, and
 * the model's thoughts when the provider shares them. Closed by default.
 */
export function WorkingRow({ live, steps = [] }: { live: Live; steps?: Entry[] }) {
  const [now, setNow] = useState(() => Date.now());
  const [open, setOpen] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const ctx = stepContext(steps, true);
  const count = ctx.shown.filter((s) => s.kind === 'tool_use').length;
  const listId = useId();
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  // Follows the newest step while you are at the end of the list.
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 48) el.scrollTop = el.scrollHeight;
  }, [steps.length, open]);
  if (live.status === 'idle') return null;
  const can = ctx.shown.length > 0;
  const head = (
    <>
      <span className={styles.spin} aria-hidden="true" />
      <b>{live.status === 'background' ? 'Background work' : 'Working'}</b>
      {live.activity ? <span className={styles.activity}>{live.activity}</span> : null}
      <span className={styles.elapsed}>
        {count ? <span>{`${count} ${count === 1 ? 'step' : 'steps'}`}</span> : null}
        {live.startedAt ? <span>{elapsed(now - live.startedAt)}</span> : null}
      </span>
      {can ? (
        <span className={styles.workingChevron} aria-hidden>
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </span>
      ) : null}
    </>
  );
  return (
    <div className={clsx(styles.workingBox, open && can && styles.workingOpen)}>
      <span className={styles.srOnly} role="status" aria-live="polite">
        {live.activity ?? (live.status === 'background' ? 'Background work' : 'Working')}
      </span>
      {can ? (
        <button
          type="button"
          className={styles.working}
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          onClick={() => setOpen(!open)}
        >
          {head}
        </button>
      ) : (
        <div className={styles.working}>{head}</div>
      )}
      {open && can ? (
        <ul
          id={listId}
          ref={list}
          className={clsx(styles.steps, styles.workingSteps)}
          aria-label="Steps so far"
        >
          {ctx.shown.map((c) => (
            <Step key={c.seq} step={c} ctx={ctx} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** The steps of the turn running now: the working row shows them, so they don't fold above it. */
function liveTurn(live: Live | null): string | null {
  return live && live.status !== 'idle' && live.turnId ? live.turnId : null;
}

export interface TimelineProps {
  entries: Entry[];
  live: Live | null;
  /** The name shown on the agent's messages. */
  agent: string;
  onAnswer?: (text: string) => void;
  /** Asks the AI to explain its last change, shown under the reply of a turn that changed files. */
  onExplain?: () => void;
  /** Inbox cards for this space (questions, approvals). */
  cards?: InboxCardData[];
  onCard?: CardHandlers;
  before?: ReactNode;
  /** Opens a file of the space in its editor: the files the chat's steps name become links. */
  onOpenFile?: (path: string) => void;
  /** Edit and send again (D22.1): left out where messages can't be edited now. */
  onEdit?: (seq: number, text: string) => Promise<boolean>;
  /**
   * Reverts the file changes of the earlier attempt a rollback mark folds. It answers until when
   * Undo works, when it can be undone.
   */
  onRevertAttempt?: (markSeq: number) => Promise<number | null | void>;
  /** Undoes that revert, within 10 s. */
  onUndoRevert?: (markSeq: number) => Promise<void>;
}

/** The conversation: your messages, the agent's, folded work, questions and the working row. */
export function TimelineView({
  entries,
  live,
  agent,
  onAnswer,
  onExplain,
  cards = [],
  onCard,
  before,
  onOpenFile,
  onEdit,
  onRevertAttempt,
  onUndoRevert,
}: TimelineProps) {
  const items = group(entries, cards);
  const running = liveTurn(live);
  const turnSteps = useMemo(
    () => (running ? entries.filter((e) => e.turnId === running && isStep(e)) : []),
    [entries, running],
  );
  /** Marks whose earlier attempt's changes are reverted now (a revert you undid doesn't count). */
  const reverted = new Set<number>();
  for (const e of entries) {
    if (typeof e.data.revertedAttempt === 'number') reverted.add(e.data.revertedAttempt);
    if (typeof e.data.undidRevert === 'number') reverted.delete(e.data.undidRevert);
  }
  const links = useMemo<FileLinks | null>(() => {
    if (!onOpenFile) return null;
    const files = new Set(entries.map(stepFile).filter((f): f is string => Boolean(f)));
    return { has: (p) => files.has(p), open: onOpenFile };
  }, [entries, onOpenFile]);
  // Explain what changed: under the latest reply, once its turn is over and it changed files.
  const explainSeq = useMemo(() => {
    if (!onExplain) return null;
    const last = entries.findLast((e) => e.kind === 'assistant' || e.kind === 'user');
    if (!last || last.kind !== 'assistant' || !last.turnId || last.turnId === running) return null;
    return entries.some((e) => e.turnId === last.turnId && e.data.writes === true) ? last.seq : null;
  }, [entries, running, onExplain]);
  // The fix shows once, under the latest sign-in error, and only while it is the last word.
  const lastEntry = entries.at(-1);
  const lastSignInError = lastEntry && needsSignIn(lastEntry) ? lastEntry.seq : null;
  const render = (list: Item[], top: boolean): ReactNode =>
    list.map((item) => {
      if (item.kind === 'work') {
        if (top && running && item.steps.every((x) => x.turnId === running)) return null;
        return <WorkFold key={`w${item.key}`} steps={item.steps} />;
      }
      if (item.kind === 'attempt')
        return (
          <AttemptFold
            key={`a${item.mark}`}
            count={item.entries.filter((x) => x.kind === 'user' || x.kind === 'assistant').length}
          >
            {render(group(item.entries, []), false)}
          </AttemptFold>
        );
      if (item.kind === 'card')
        return <InboxCardView key={item.card.id} card={item.card} {...(onCard ? { on: onCard } : {})} />;
      const e = item.entry;
      switch (e.kind) {
        case 'user':
          return <UserMessage key={e.seq} entry={e} onEdit={top ? onEdit : undefined} />;
        case 'assistant':
          return (
            <div key={e.seq} className={styles.ai}>
              <Who label={agent} at={e.at} />
              <RichText text={e.text} />
              {top && e.seq === explainSeq && onExplain ? (
                <button type="button" className={styles.explain} onClick={onExplain}>
                  <Sparkles size={13} aria-hidden="true" />
                  Explain what changed
                </button>
              ) : null}
            </div>
          );
        case 'ask':
          return <Ask key={e.seq} entry={e} {...(onAnswer ? { onAnswer } : {})} />;
        case 'error':
          return (
            <Fragment key={e.seq}>
              <div className={styles.error} role="alert">
                <CircleAlert size={14} aria-hidden /> {e.text}
              </div>
              {e.seq === lastSignInError ? (
                <SignInFix {...(isAgentErrorCode(e.data.code) ? { code: e.data.code } : {})} />
              ) : null}
            </Fragment>
          );
        case 'system': {
          const mark = rollbackOf(e);
          if (mark)
            return (
              <RollbackCard
                key={e.seq}
                mark={mark}
                turns={attemptTurns(entries, mark)}
                reverted={reverted.has(e.seq)}
                {...(top && onRevertAttempt ? { onRevert: () => onRevertAttempt(e.seq) } : {})}
                {...(top && onUndoRevert ? { onUndo: () => onUndoRevert(e.seq) } : {})}
              />
            );
          return (
            <div key={e.seq} className={styles.sysline}>
              {e.text}
            </div>
          );
        }
        case 'compact':
          return (
            <div key={e.seq} className={styles.sysline}>
              {e.text}
            </div>
          );
        default:
          return <Fragment key={e.seq} />;
      }
    });

  return (
    <FileLinksContext.Provider value={links}>
      <div className={styles.msgsIn} data-testid="timeline" data-conversation="space">
        {before}
        {render(items, true)}
        {live?.partial ? (
          <div className={styles.ai} aria-live="polite">
            <Who label={agent} />
            <RichText text={live.partial} />
          </div>
        ) : null}
        {live ? <WorkingRow live={live} steps={turnSteps} /> : null}
      </div>
    </FileLinksContext.Provider>
  );
}
