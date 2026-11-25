import { Button, RequirementList, Meta, Segmented, Textarea, type RequirementRow } from '@strukt/ui-kit';
import { clsx } from 'clsx';
import { ExternalLink, FileCode, ImagePlus, RefreshCw, Sparkles, X } from 'lucide-react';
import { useState } from 'react';
import { ago } from '../work/types';
import s from './CodeReview.module.css';
import { POST_ACTION } from './Dialogs';
import {
  EmptyState,
  LineLink,
  Pill,
  SEVERITY,
  SEVERITY_ORDER,
  Sev,
  Skeleton,
  modelFacts,
  plural,
  shortSha,
} from './parts';
import { VERDICT_LABEL, type DraftComment, type Finding, type ReviewDetail, type Verdict } from './types';
import { useCodeReview } from './useCodeReview';

/** A finding with the draft comment made from it, or one of your own comments. */
interface Item {
  key: string;
  finding: Finding | null;
  comment: DraftComment | null;
  path: string | null;
  line: number | null;
}

type GroupBy = 'file' | 'severity';
const RANK = { high: 0, med: 1, low: 2 } as const;
const rank = (i: Item) => (i.finding ? RANK[i.finding.severity] : 3);

/** Pairs each finding with its draft comment; comments left over are yours. */
export function draftItems(detail: ReviewDetail): Item[] {
  const report = detail.report?.status === 'done' ? detail.report : null;
  const comments = detail.draft?.comments ?? [];
  const used = new Set<string>();
  const items: Item[] = [];
  for (const f of report?.findings ?? []) {
    if (f.state === 'fixed') continue;
    const c =
      comments.find((x) => x.findingId === f.id) ??
      comments.find((x) => !x.findingId && !used.has(x.id) && x.path === f.file && x.line === f.line);
    if (c) used.add(c.id);
    items.push({ key: f.id, finding: f, comment: c ?? null, path: f.file ?? null, line: f.line ?? null });
  }
  for (const c of comments)
    if (!used.has(c.id)) items.push({ key: c.id, finding: null, comment: c, path: c.path, line: c.line });
  return items;
}

function groupItems(items: Item[], by: GroupBy): { id: string; title: string; items: Item[] }[] {
  const groups = new Map<string, Item[]>();
  for (const i of items) {
    const k = by === 'file' ? (i.path ?? '') : i.finding ? i.finding.severity : 'yours';
    groups.set(k, [...(groups.get(k) ?? []), i]);
  }
  const sorted = (list: Item[]) =>
    [...list].sort((a, b) => rank(a) - rank(b) || (a.line ?? 0) - (b.line ?? 0));
  if (by === 'severity')
    return [...SEVERITY_ORDER, 'yours' as const]
      .filter((k) => groups.has(k))
      .map((k) => ({
        id: k,
        title: k === 'yours' ? 'Your comments' : SEVERITY[k],
        items: sorted(groups.get(k)!),
      }));
  return [...groups.entries()]
    .map(([k, list]) => ({ id: k || 'general', title: k || 'Not on a line', items: sorted(list) }))
    .sort(
      (a, b) =>
        Math.min(...a.items.map(rank)) - Math.min(...b.items.map(rank)) ||
        (a.id === 'general' ? 1 : b.id === 'general' ? -1 : a.title.localeCompare(b.title)),
    );
}

/** Draft review: the AI's verdict, its findings by file or severity, and what you post. */
export function DraftTab({ detail, onPost }: { detail: ReviewDetail; onPost: (v: Verdict) => void }) {
  const act = useCodeReview((x) => x.act);
  const [by, setBy] = useState<GroupBy>('file');
  if (detail.posted && !detail.draft)
    return (
      <div className={s.pad}>
        <div className={clsx(s.verdict, s.verdictOk)}>
          <Pill tone={detail.verdict.tone}>{detail.verdict.label}</Pill>
          <div>
            <b>Posted {ago(detail.posted.at)}</b> with {plural(detail.posted.comments, 'line comment')} on{' '}
            {shortSha(detail.posted.sha)}.
          </div>
          <Button
            variant="ghost"
            size="sm"
            icon={<ExternalLink />}
            onClick={() => window.open(detail.posted!.url, '_blank', 'noopener')}
          >
            Open on {detail.hostName}
          </Button>
        </div>
      </div>
    );
  const report = detail.report;
  const items = draftItems(detail);
  const groups = groupItems(items, by);
  const counts = SEVERITY_ORDER.map(
    (k) => [k, items.filter((i) => i.finding?.severity === k).length] as const,
  ).filter(([, n]) => n);
  const run = () => void act('codeReview.review', { codeReviewId: detail.id });
  const pre = detail.preReview?.status === 'done' ? detail.preReview : null;
  return (
    <div className={s.draft}>
      <div className={s.draftMain}>
        {report?.status === 'running' ? (
          <div className={clsx(s.verdict, s.verdictNone)}>
            <Pill tone="none">Reviewing</Pill>
            <div className={s.grow}>
              <Skeleton rows={2} label="The AI is reviewing" />
            </div>
          </div>
        ) : report?.status === 'done' ? (
          <div className={clsx(s.verdict, report.tone === 'ok' && s.verdictOk)}>
            <Pill tone={report.tone}>{report.label}</Pill>
            <div className={s.grow}>
              <b>{report.headline}</b> {report.summary}
              <div className={s.verdictMeta}>
                <Sparkles size={13} aria-hidden />{' '}
                <Meta truncate>
                  {modelFacts(report)}
                  {`reviewed ${shortSha(report.sha)}`}
                  {report.sha !== detail.headSha ? 'the PR changed since' : null}
                </Meta>
              </div>
            </div>
            {report.sha !== detail.headSha ? (
              <Button size="sm" variant="ghost" icon={<RefreshCw />} onClick={run}>
                Review again
              </Button>
            ) : null}
          </div>
        ) : (
          <EmptyState
            title={
              report?.status === 'error'
                ? 'The AI review stopped'
                : pre
                  ? `Pre-review only: ${pre.label}`
                  : 'No AI review yet'
            }
            action={
              <Button size="sm" variant="primary" icon={<Sparkles />} onClick={run}>
                Review with AI
              </Button>
            }
          >
            {report?.status === 'error'
              ? `${report.error ?? 'It ended early.'} Run it again, or write your review yourself.`
              : `${pre ? `${pre.headline} ` : ''}A full review drafts findings and line comments for you. You can also write your own: click a line number in Files.`}
          </EmptyState>
        )}

        <section aria-label="Findings and comments">
          <div className={s.secTitle}>
            <h3>Findings and comments</h3>
            <span className={s.n}>{items.length}</span>
            {counts.length ? (
              <span className={s.muted}>
                {counts.map(([k, n]) => `${n} ${SEVERITY[k].toLowerCase()}`).join(', ')}
              </span>
            ) : null}
            {items.length ? (
              <div className={s.secRight}>
                <Segmented
                  label="Group by"
                  value={by}
                  onChange={setBy}
                  options={[
                    { value: 'file', label: 'By file' },
                    { value: 'severity', label: 'By severity' },
                  ]}
                />
              </div>
            ) : null}
          </div>
          {items.length ? (
            <div className={s.groups}>
              {groups.map((g) => (
                <div key={g.id} className={s.card} role="group" aria-label={g.title}>
                  <div className={s.groupHead}>
                    {by === 'file' && g.id !== 'general' ? <FileCode size={14} aria-hidden /> : null}
                    <span className={by === 'file' && g.id !== 'general' ? s.mono : undefined}>
                      {g.title}
                    </span>
                    <span className={s.n}>{g.items.length}</span>
                  </div>
                  {g.items.map((i) => (
                    <DraftItem key={i.key} detail={detail} item={i} showFile={by === 'severity'} />
                  ))}
                </div>
              ))}
            </div>
          ) : report?.status === 'running' ? (
            <div className={s.card}>
              <Skeleton rows={4} label="Loading the findings" />
            </div>
          ) : (
            <EmptyState
              title="No line comments yet"
              action={
                <Button size="sm" onClick={() => useCodeReview.getState().setTab('files')}>
                  Open Files
                </Button>
              }
            >
              Click a line number in Files to comment on it.
            </EmptyState>
          )}
        </section>
      </div>
      <PostPanel
        // A newer report replaces an untouched draft: a new key shows its text.
        key={`${detail.id}:${detail.draft?.reportId ?? ''}`}
        detail={detail}
        onPost={onPost}
      />
    </div>
  );
}

function DraftItem({ detail, item, showFile }: { detail: ReviewDetail; item: Item; showFile: boolean }) {
  const act = useCodeReview((x) => x.act);
  const [editing, setEditing] = useState(false);
  const { finding: f, comment: c } = item;
  const body = detail.draft?.body ?? '';
  const id = detail.id;
  const onLine = item.path !== null && item.line !== null;
  // A finding with no line goes into the general comment instead.
  const inBody = Boolean(f && !c && !onLine && body.includes(`(${f.id})`));
  const posted = c ? c.include : inBody;
  const suggestion = f ? (f.detail ? `${f.title}. ${f.detail}` : f.title) : '';
  const keep = async (text: string) => {
    if (c)
      await act('codeReview.updateComment', { codeReviewId: id, commentId: c.id, body: text, include: true });
    else if (onLine)
      await act('codeReview.addComment', {
        codeReviewId: id,
        path: item.path,
        line: item.line,
        side: 'new',
        body: text,
      });
    else
      await act('codeReview.saveDraft', {
        codeReviewId: id,
        body: `${body}${body && !body.endsWith('\n') ? '\n\n' : ''}- ${text} (${f!.id})`,
      });
  };
  const what = f ? (f.title ? f.title : f.id) : 'your comment';
  return (
    <div className={clsx(s.dItem, !posted && s.dropped)}>
      <span className={s.fid}>{f?.id ?? 'You'}</span>
      <div className={s.dBody}>
        {f ? <b>{f.title}</b> : null}
        {item.path && (showFile || f) ? (
          <div>
            <LineLink detail={detail} path={item.path} line={item.line ?? undefined} short={!showFile} />
          </div>
        ) : null}
        {f?.detail ? <div className={s.fdetail}>{f.detail}</div> : null}
        {editing ? (
          <Editor
            initial={c?.body ?? suggestion}
            label={`Edit the comment for ${f?.id ?? `line ${item.line}`}`}
            onCancel={() => setEditing(false)}
            onSave={async (text) => {
              await keep(text);
              setEditing(false);
            }}
          />
        ) : c ? (
          <div className={s.dComment}>
            <span className={s.dWho}>{c.include ? 'Posted on this line' : 'Dropped, not posted'}</span>
            <p>{c.body}</p>
          </div>
        ) : (
          <div className={s.dWho}>
            {inBody
              ? 'In the general comment'
              : onLine
                ? 'Not in the review yet'
                : 'Not on a line. Keep adds it to the general comment.'}
          </div>
        )}
        {editing ? null : (
          <div className={s.btns}>
            <Button size="sm" variant="ghost" onClick={() => setEditing(true)} aria-label={`Edit ${what}`}>
              Edit
            </Button>
            {posted ? (
              c ? (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Drop ${what}`}
                  onClick={() =>
                    void act('codeReview.updateComment', {
                      codeReviewId: id,
                      commentId: c.id,
                      include: false,
                    })
                  }
                >
                  Drop
                </Button>
              ) : null
            ) : (
              <Button
                size="sm"
                aria-label={`Keep ${what}`}
                onClick={() =>
                  void (c
                    ? act('codeReview.updateComment', { codeReviewId: id, commentId: c.id, include: true })
                    : keep(suggestion))
                }
              >
                Keep
              </Button>
            )}
            {c && !f ? (
              <Button
                size="sm"
                variant="ghost"
                icon={<X />}
                aria-label={`Remove the comment on line ${c.line}`}
                onClick={() => void act('codeReview.removeComment', { codeReviewId: id, commentId: c.id })}
              >
                Remove
              </Button>
            ) : null}
          </div>
        )}
      </div>
      {f ? <Sev severity={f.severity} /> : <span className={s.mine2}>Yours</span>}
    </div>
  );
}

function Editor({
  initial,
  label,
  onSave,
  onCancel,
}: {
  initial: string;
  label: string;
  onSave: (text: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  return (
    <div className={s.editor}>
      <Textarea
        aria-label={label}
        autoFocus
        rows={3}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onCancel();
        }}
      />
      <div className={s.btns}>
        <Button
          size="sm"
          variant="primary"
          loading={busy}
          disabled={!text.trim()}
          onClick={async () => {
            setBusy(true);
            await onSave(text.trim());
            setBusy(false);
          }}
        >
          Save
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/** The general comment, what gets posted where, and the three ways to post it. */
function PostPanel({ detail, onPost }: { detail: ReviewDetail; onPost: (v: Verdict) => void }) {
  const act = useCodeReview((x) => x.act);
  const saved = detail.draft?.body ?? '';
  const [body, setBody] = useState(saved);
  const [uploading, setUploading] = useState(false);
  const comments = detail.draft?.comments ?? [];
  const kept = comments.filter((c) => c.include);
  const files = new Set(kept.map((c) => c.path)).size;
  const dropped = comments.length - kept.length;
  const aiVerdict = detail.report?.status === 'done' ? detail.report.verdict : null;
  const suggested = aiVerdict ?? detail.draft?.event ?? null;
  const save = async () => {
    if (body !== saved) await act('codeReview.saveDraft', { codeReviewId: detail.id, body });
  };
  const attach = async (f: File) => {
    setUploading(true);
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(f);
    });
    const out = await act<{ markdown: string }>('codeReview.attachImage', {
      codeReviewId: detail.id,
      name: f.name,
      contentType: f.type,
      data,
    });
    if (out) {
      const next = `${body}${body && !body.endsWith('\n') ? '\n\n' : ''}${out.markdown}`;
      setBody(next);
      await act('codeReview.saveDraft', { codeReviewId: detail.id, body: next });
    }
    setUploading(false);
  };
  const rows: RequirementRow[] = [
    {
      id: 'where',
      tone: 'ok',
      label: (
        <>
          {detail.repo} #{detail.number} on {detail.hostName}
        </>
      ),
      reason: (
        <>
          <code>{detail.head}</code> → <code>{detail.base}</code> at {shortSha(detail.headSha)}
        </>
      ),
    },
    {
      id: 'body',
      tone: body.trim() ? 'ok' : 'no',
      label: body.trim() ? 'The general comment' : 'No general comment yet',
    },
    {
      id: 'lines',
      tone: kept.length ? 'ok' : 'no',
      label: kept.length
        ? `${plural(kept.length, 'line comment')} on ${plural(files, 'file')}`
        : 'No line comments',
      ...(dropped ? { reason: `${dropped} dropped, not posted` } : {}),
    },
  ];
  const can = detail.can.post;
  return (
    <aside className={s.aside} aria-label="Your review">
      <div className={clsx(s.card, s.box, s.asideIn)}>
        <div>
          <label className={s.lbl} htmlFor={`cr-body-${detail.id}`}>
            General comment
          </label>
          <Textarea
            id={`cr-body-${detail.id}`}
            className={s.tx}
            value={body}
            placeholder="What you think of the change, in a few sentences."
            onChange={(e) => setBody(e.target.value)}
            onBlur={() => void save()}
          />
          {detail.can.images ? (
            <label className={s.attach}>
              <ImagePlus size={14} aria-hidden /> {uploading ? 'Uploading…' : 'Attach an image'}
              <input
                type="file"
                accept="image/png,image/jpeg,image/gif,image/webp"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void attach(f);
                  e.target.value = '';
                }}
              />
            </label>
          ) : null}
        </div>
        <div>
          <span className={s.lbl}>What gets posted</span>
          <RequirementList rows={rows} label="What gets posted" />
        </div>
        <div>
          <span className={s.lbl}>Post</span>
          <div className={s.postBtns}>
            {(['comment', 'request_changes', 'approve'] as const).map((v) => (
              <Button
                key={v}
                variant={v === suggested ? 'primary' : 'default'}
                disabled={!can}
                onClick={async () => {
                  await save();
                  onPost(v);
                }}
              >
                {POST_ACTION[v]}
              </Button>
            ))}
          </div>
          <p className={s.muted}>
            {can
              ? `${aiVerdict ? `The AI suggests ${VERDICT_LABEL[aiVerdict]}. ` : ''}Each one shows what posts and asks first. Approving doesn't merge.`
              : `${detail.hostName} can't take reviews from Strukt. Post it on ${detail.hostName}.`}
          </p>
        </div>
      </div>
    </aside>
  );
}
