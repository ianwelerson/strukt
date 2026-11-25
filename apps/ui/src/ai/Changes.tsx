import { Button, Dialog, IconButton, Segmented } from '@strukt/ui-kit';
import type { AiHunk, AiHunks } from '@strukt/strukt-vscode/protocol';
import { clsx } from 'clsx';
import { Code2, FileCode, MessageSquare, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import styles from './Ai.module.css';
import type { Changes, FileChange } from './types';
import { aiBridge } from './useAi';

const split = (path: string) => {
  const i = path.lastIndexOf('/');
  return i < 0 ? { name: path, dir: '' } : { name: path.slice(i + 1), dir: path.slice(0, i) };
};

function Counts({ file }: { file: FileChange }) {
  if (file.added === null) return <span className={styles.counts}>binary</span>;
  return (
    <span className={styles.counts}>
      <span className={styles.add}>+{file.added}</span>{' '}
      <span className={styles.del}>−{file.deleted ?? 0}</span>
    </span>
  );
}

export interface ChangesPanelProps {
  changes: Changes | null;
  error: string | null;
  branch: string;
  selected: string | null;
  onOpen: (path: string) => void;
  /** Left out when the project's editor is off (ADR 0035). */
  onOpenEditor?: () => void;
  /** With it, Keep all and Revert all AI changes… act on every AI change still in the files. */
  spaceId?: string;
  onChanged?: () => void;
}

/**
 * Keep all and Revert all AI changes… under the list. Revert asks first: it puts back what was
 * there before the AI's changes and leaves your own edits.
 */
function AllChanges({ spaceId, onChanged }: { spaceId: string; onChanged?: (() => void) | undefined }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState<'keep' | 'revert' | null>(null);
  const run = async (what: 'keep' | 'revert') => {
    setBusy(what);
    try {
      const r = await aiBridge().query<AiHunks>('ai.hunks', { spaceId });
      const all = r.files.flatMap((f) => f.hunks).filter((h) => what === 'keep' || h.state === 'live');
      // Bottom up per file, so each revert leaves the lines above where they were.
      for (const h of [...all].sort((a, b) => b.line - a.line))
        await aiBridge().write(what === 'keep' ? 'ai.keepHunk' : 'ai.revertHunk', { spaceId, hunkId: h.id });
    } catch {
      // The list refreshes either way and shows what is left.
    } finally {
      setBusy(null);
      onChanged?.();
    }
  };
  return (
    <div className={clsx(styles.footActs, styles.allActs)}>
      <Button size="sm" loading={busy === 'keep'} onClick={() => void run('keep')}>
        Keep all
      </Button>
      <Button
        size="sm"
        variant="ghost"
        loading={busy === 'revert'}
        aria-haspopup="dialog"
        onClick={() => setAsking(true)}
      >
        Revert all AI changes…
      </Button>
      <Dialog
        open={asking}
        onOpenChange={setAsking}
        title="Revert all AI changes?"
        description="Puts back what was there before the AI's changes in every file. Your own edits stay. You can't undo it here."
        footer={
          <>
            <Button onClick={() => setAsking(false)}>Cancel</Button>
            <Button
              variant="danger"
              onClick={() => {
                setAsking(false);
                void run('revert');
              }}
            >
              Revert all
            </Button>
          </>
        }
      />
    </div>
  );
}

/** Files changed by the AI this turn, or everything changed in the space. */
export function ChangesPanel({
  changes,
  error,
  branch,
  selected,
  onOpen,
  onOpenEditor,
  spaceId,
  onChanged,
}: ChangesPanelProps) {
  const [scope, setScope] = useState<'turn' | 'all'>('turn');
  const files = changes ? (scope === 'turn' ? changes.thisTurn : changes.all) : [];
  return (
    <aside className={styles.changes} aria-label="Changes">
      <div className={styles.changesHead}>
        <b>Changes</b>
        <span className={styles.count}>
          {files.length} {files.length === 1 ? 'file' : 'files'}
        </span>
        <Segmented
          className={styles.seg}
          label="Which changes"
          value={scope}
          onChange={setScope}
          options={[
            { value: 'turn', label: 'This turn' },
            { value: 'all', label: 'All' },
          ]}
        />
      </div>
      {error ? (
        <div className={styles.changesEmpty} role="alert">
          The changes can't be read: {error}
        </div>
      ) : changes && !changes.available ? (
        <div className={styles.changesEmpty}>This space has no folder yet.</div>
      ) : files.length === 0 ? (
        <div className={styles.changesEmpty}>
          {scope === 'turn'
            ? 'The AI changed no files in its last turn.'
            : 'Nothing has changed in this space yet.'}
        </div>
      ) : (
        <ul className={styles.changeList}>
          {files.map((f) => {
            const { name, dir } = split(f.path);
            return (
              <li key={f.path}>
                <button
                  type="button"
                  className={styles.change}
                  aria-current={selected === f.path}
                  onClick={() => onOpen(f.path)}
                  title={f.byAi ? `${f.path}, changed by the AI` : f.path}
                >
                  {f.byAi ? (
                    <span className={styles.dot} aria-label="Changed by the AI" />
                  ) : (
                    <span className={styles.noDot} />
                  )}
                  <FileCode size={16} className={styles.fic} aria-hidden />
                  <span className={styles.file}>
                    <span className={styles.name}>{name}</span>
                    {dir ? <span className={styles.dir}>{dir}</span> : null}
                  </span>
                  <Counts file={f} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {spaceId && files.some((f) => f.byAi) ? <AllChanges spaceId={spaceId} onChanged={onChanged} /> : null}
      <div className={styles.changesFoot}>
        <span>
          Branch <code>{branch}</code>
        </span>
        {onOpenEditor ? (
          <div className={styles.footActs}>
            <Button size="sm" variant="ghost" icon={<Code2 size={14} />} onClick={onOpenEditor}>
              Open editor
            </Button>
          </div>
        ) : null}
      </div>
    </aside>
  );
}

type Line = { kind: 'hunk' | 'add' | 'del' | 'ctx'; text: string; a?: number; b?: number };

/** Parses a unified diff into rows with old and new line numbers. */
export function parseDiff(diff: string): Line[] {
  const out: Line[] = [];
  let a = 0;
  let b = 0;
  let inHunk = false;
  for (const raw of diff.split('\n')) {
    const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(raw);
    if (m) {
      a = Number(m[1]);
      b = Number(m[2]);
      inHunk = true;
      out.push({ kind: 'hunk', text: raw });
      continue;
    }
    if (!inHunk || raw.startsWith('\\')) continue;
    if (raw.startsWith('+')) out.push({ kind: 'add', text: raw.slice(1), b: b++ });
    else if (raw.startsWith('-')) out.push({ kind: 'del', text: raw.slice(1), a: a++ });
    else if (raw.startsWith(' ')) out.push({ kind: 'ctx', text: raw.slice(1), a: a++, b: b++ });
  }
  return out;
}

/** A side-by-side row: the old line on the left, the new one on the right (the mock's `.drow`). */
export interface SplitRow {
  left?: { n: number; text: string; del: boolean };
  right?: { n: number; text: string; add: boolean };
}

export interface SplitHunk {
  header: string;
  /** New-side lines the hunk covers, 1-based and inclusive. */
  from: number;
  to: number;
  rows: SplitRow[];
}

/** Turns parsed diff lines into side-by-side hunks, pairing removed lines with added ones. */
export function splitDiff(lines: Line[]): SplitHunk[] {
  const hunks: SplitHunk[] = [];
  let dels: Line[] = [];
  let adds: Line[] = [];
  const flush = (h: SplitHunk | undefined) => {
    if (!h) return;
    for (let i = 0; i < Math.max(dels.length, adds.length); i++) {
      const d = dels[i];
      const a = adds[i];
      h.rows.push({
        ...(d ? { left: { n: d.a!, text: d.text, del: true } } : {}),
        ...(a ? { right: { n: a.b!, text: a.text, add: true } } : {}),
      });
    }
    dels = [];
    adds = [];
  };
  for (const l of lines) {
    const h = hunks.at(-1);
    if (l.kind === 'hunk') {
      flush(h);
      const m = /\+(\d+)(?:,(\d+))?/.exec(l.text);
      const from = Number(m?.[1] ?? 1);
      const len = m?.[2] === undefined ? 1 : Number(m[2]);
      hunks.push({ header: l.text, from, to: from + Math.max(0, len - 1), rows: [] });
    } else if (l.kind === 'del') dels.push(l);
    else if (l.kind === 'add') adds.push(l);
    else if (h) {
      flush(h);
      h.rows.push({
        left: { n: l.a!, text: l.text, del: false },
        right: { n: l.b!, text: l.text, add: false },
      });
    }
  }
  flush(hunks.at(-1));
  return hunks;
}

/** The AI hunks that fall inside a diff hunk's new lines. */
export const aiHunksIn = (hunk: SplitHunk, ai: readonly AiHunk[]): AiHunk[] =>
  ai.filter((h) => h.line >= hunk.from && h.line <= hunk.to + 1);

const message = (e: unknown) =>
  (e instanceof Error ? e.message : String(e)).replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    '',
  );

/**
 * One file's diff over the conversation, side by side, with Keep and Revert for each of the
 * AI's hunks and for the whole file. Esc goes back to the chat.
 */
export function DiffOverlay({
  spaceId,
  path,
  onClose,
  onOpenEditor,
  onAsk,
  onChanged,
}: {
  spaceId: string;
  path: string;
  onClose: () => void;
  /** Left out when the project's editor is off (ADR 0035). */
  onOpenEditor?: () => void;
  /** "Ask about this": puts a question in the message box. */
  onAsk?: (text: string) => void;
  /** After Keep or Revert, so the Changes list and the editor catch up. */
  onChanged?: () => void;
}) {
  const [diff, setDiff] = useState<{ path: string; text: string } | null>(null);
  const [ai, setAi] = useState<{ path: string; hunks: AiHunk[]; agent: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true;
    const bridge = aiBridge();
    bridge
      .query<{ diff: string }>('ai.diff', { spaceId, path })
      .then((r) => {
        if (!live) return;
        setDiff({ path, text: r.diff });
        setError(null);
      })
      .catch((e: unknown) => {
        if (!live) return;
        // A file whose changes were all reverted has no diff left.
        setDiff({ path, text: '' });
        setError(message(e));
      });
    bridge
      .query<AiHunks>('ai.hunks', { spaceId, path })
      .then(
        (r) =>
          live && setAi({ path, agent: r.agent, hunks: r.files.find((f) => f.path === path)?.hunks ?? [] }),
      )
      .catch(() => live && setAi({ path, agent: 'The AI', hunks: [] }));
    return () => {
      live = false;
    };
  }, [spaceId, path, version]);
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const hunks = diff?.path === path ? splitDiff(parseDiff(diff.text)) : [];
  const mine = ai?.path === path ? ai.hunks : [];
  const agent = ai?.agent ?? 'The AI';
  const counts = hunks
    .flatMap((h) => h.rows)
    .reduce((c, r) => ({ add: c.add + (r.right?.add ? 1 : 0), del: c.del + (r.left?.del ? 1 : 0) }), {
      add: 0,
      del: 0,
    });

  const act = async (label: string, run: () => Promise<unknown>) => {
    setBusy(label);
    try {
      await run();
      setError(null);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(null);
      setVersion((v) => v + 1);
      onChanged?.();
    }
  };
  const keep = (ids: string[]) =>
    act(`keep:${ids.join()}`, async () => {
      for (const hunkId of ids) await aiBridge().write('ai.keepHunk', { spaceId, hunkId });
    });
  // Bottom up, so each revert leaves the lines of the ones above where they were.
  const revert = (list: AiHunk[]) =>
    act(`revert:${list.map((h) => h.id).join()}`, async () => {
      for (const h of [...list].sort((a, b) => b.line - a.line))
        await aiBridge().write('ai.revertHunk', { spaceId, hunkId: h.id });
    });
  const live = mine.filter((h) => h.state === 'live');
  // Revert… always asks first (Window v3's confirms): it puts back what was there before.
  const [asking, setAsking] = useState<AiHunk[] | null>(null);
  const confirmRevert = asking ? (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : setAsking(null))}
      title={
        asking.length === live.length && asking.length > 1
          ? `Revert ${agent}'s changes in ${path}?`
          : 'Revert this change?'
      }
      description={`Puts back what was there before ${agent}'s ${asking.length === 1 ? 'change' : `${asking.length} changes`}. Your own edits stay. You can't undo it here.`}
      footer={
        <>
          <Button onClick={() => setAsking(null)}>Cancel</Button>
          <Button
            variant="danger"
            onClick={() => {
              const list = asking;
              setAsking(null);
              void revert(list);
            }}
          >
            Revert
          </Button>
        </>
      }
    />
  ) : null;

  return (
    <section className={styles.diff} aria-label={`Diff of ${path}`}>
      <div className={styles.diffHead}>
        <b>{path}</b>
        <span className={styles.counts}>
          <span className={styles.add}>+{counts.add}</span> <span className={styles.del}>−{counts.del}</span>
        </span>
        <div className={styles.right}>
          {mine.length ? (
            <>
              <Button
                size="sm"
                onClick={() => void keep(mine.map((h) => h.id))}
                loading={busy === `keep:${mine.map((h) => h.id).join()}`}
              >
                Keep
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={!live.length}
                title={
                  live.length ? `Revert ${agent}'s changes in this file` : 'You edited these changes since'
                }
                aria-haspopup="dialog"
                onClick={() => setAsking(live)}
              >
                Revert…
              </Button>
            </>
          ) : null}
          {onAsk ? (
            <Button
              size="sm"
              variant="ghost"
              icon={<MessageSquare size={14} />}
              onClick={() => onAsk(`About \`${path}\`: `)}
            >
              Ask about this
            </Button>
          ) : null}
          {onOpenEditor ? (
            <Button size="sm" variant="ghost" icon={<Code2 size={14} />} onClick={onOpenEditor}>
              Open in editor
            </Button>
          ) : null}
          <IconButton label="Back to the chat" shortcut="Esc" icon={<X size={16} />} onClick={onClose} />
        </div>
      </div>
      {confirmRevert}
      <div className={styles.diffBody}>
        {error ? (
          <div className={styles.diffError} role="alert">
            {error}
          </div>
        ) : diff?.path === path && !hunks.length ? (
          // A file the AI named that has no changes against the base branch.
          <div className={styles.diffError}>No changes in this file against the base branch.</div>
        ) : null}
        {hunks.map((h, i) => {
          const inside = aiHunksIn(h, mine);
          return (
            <div key={i} className={styles.split}>
              {inside.length ? (
                inside.map((a) => (
                  <div key={a.id} className={styles.hunk}>
                    <span>
                      @@ turn {a.turnSeq} @@{a.state === 'edited' ? ' (you edited it since)' : ''}
                    </span>
                    <span className={styles.hunkActs}>
                      <Button
                        size="sm"
                        variant="ghost"
                        loading={busy === `keep:${a.id}`}
                        onClick={() => void keep([a.id])}
                      >
                        Keep
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        loading={busy === `revert:${a.id}`}
                        disabled={a.state !== 'live'}
                        title={
                          a.state === 'live'
                            ? `Put back what was here before ${agent}'s change`
                            : 'You edited these lines since, so revert them by hand'
                        }
                        aria-haspopup="dialog"
                        onClick={() => setAsking([a])}
                      >
                        Revert…
                      </Button>
                    </span>
                  </div>
                ))
              ) : (
                <div className={styles.hunk}>
                  <span>{h.header}</span>
                </div>
              )}
              {h.rows.map((r, j) => (
                <div key={j} className={styles.drow}>
                  <span className={styles.ln}>{r.left?.n ?? ''}</span>
                  <span className={clsx(styles.side, r.left?.del && styles.dDel, !r.left && styles.emp)}>
                    {r.left?.text ?? ''}
                  </span>
                  <span className={styles.ln}>{r.right?.n ?? ''}</span>
                  <span className={clsx(styles.side, r.right?.add && styles.dAdd, !r.right && styles.emp)}>
                    {r.right?.text ?? ''}
                  </span>
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </section>
  );
}
