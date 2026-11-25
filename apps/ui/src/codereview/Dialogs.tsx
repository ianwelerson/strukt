import { Button, Dialog } from '@strukt/ui-kit';
import { EyeOff, Send } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTravel } from '../travel/useTravel';
import { ProviderIcon } from '../work/WorkView';
import s from './CodeReview.module.css';
import { base, mbOf, plural, shortSha } from './parts';
import { VERDICT_LABEL, type ReviewDetail, type Verdict } from './types';
import { useCodeReview } from './useCodeReview';

/** What the confirm button and the draft's buttons say for each kind of review. */
export const POST_ACTION: Record<Verdict, string> = {
  comment: 'Post as comment',
  request_changes: 'Request changes',
  approve: 'Approve',
};

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={s.field}>
      <small>{label}</small>
      <b>{children}</b>
    </div>
  );
}

/** The PR, its branch and the commit, the same in every Code Review dialog. */
function PrFields({ detail, extra }: { detail: ReviewDetail; extra?: ReactNode }) {
  return (
    <div className={s.fields}>
      <Field label="Pull request">
        {detail.repo} #{detail.number}
      </Field>
      <Field label="Branch">
        <code>{detail.head}</code> → <code>{detail.base}</code>
      </Field>
      {extra}
    </div>
  );
}

/**
 * Posting a review is an external action: this shows exactly what goes to the code host, on
 * which PR and commit, and posts only when you confirm. Approving never merges.
 */
export function PostDialog({
  detail,
  event,
  onClose,
}: {
  detail: ReviewDetail;
  event: Verdict;
  onClose: () => void;
}) {
  const act = useCodeReview((x) => x.act);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [queued, setQueued] = useState(false);
  const label = VERDICT_LABEL[event];
  const all = detail.draft?.comments ?? [];
  const kept = all.filter((c) => c.include);
  const dropped = all.length - kept.length;
  const body = detail.draft?.body.trim() ?? '';
  const needsBody = event !== 'approve' && !body;
  const report = detail.report?.status === 'done' ? detail.report : null;
  const stale = report !== null && report.sha !== detail.headSha;
  const suggested = report?.verdict && report.verdict !== event ? VERDICT_LABEL[report.verdict] : null;
  const what =
    event === 'approve' && !body && !kept.length
      ? '.'
      : ` with ${body ? 'the general comment' : 'no general comment'}${kept.length ? ` and ${plural(kept.length, 'inline comment')}` : ''}.`;
  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      width={640}
      title={`${label} on #${detail.number}?`}
      description={
        needsBody
          ? `Write a general comment in Draft review first. ${detail.hostName} posts it with the review.`
          : `Posts to ${detail.hostName} from your account${what}`
      }
      footer={
        <div className={s.foot}>
          <span className={s.footLeft}>
            <ProviderIcon provider={detail.provider} size="sm" /> From your {detail.hostName} account
          </span>
          {queued ? (
            <>
              <Button onClick={onClose}>Close</Button>
              <Button
                variant="primary"
                onClick={() => {
                  useTravel.getState().setOutboxOpen(true);
                  onClose();
                }}
              >
                Open the Outbox
              </Button>
            </>
          ) : (
            <>
              <Button onClick={onClose}>Cancel</Button>
              <Button
                variant="primary"
                icon={<Send />}
                loading={busy}
                disabled={needsBody}
                onClick={async () => {
                  setBusy(true);
                  const out = await act<{ queued?: unknown }>('codeReview.post', {
                    codeReviewId: detail.id,
                    event,
                    confirmed: true,
                  });
                  setBusy(false);
                  if (out?.queued) setQueued(true);
                  else if (out !== undefined) onClose();
                  else setError(useCodeReview.getState().error);
                }}
              >
                {label}
              </Button>
            </>
          )}
        </div>
      }
    >
      <div className={s.form}>
        <PrFields
          detail={detail}
          extra={
            <>
              <Field label="Review as">{label}</Field>
              <Field label="On commit">
                <code>{shortSha(detail.headSha)}</code>
              </Field>
            </>
          }
        />
        <div>
          <span className={s.lbl}>General comment</span>
          {body ? (
            <div className={s.preview}>{body}</div>
          ) : (
            <p className={s.muted}>None. {event === 'approve' ? 'An approval can go without one.' : ''}</p>
          )}
        </div>
        <div>
          <span className={s.lbl}>
            Inline comments ({kept.length}
            {dropped ? ` posted, ${dropped} dropped` : ''})
          </span>
          {kept.length ? (
            <ul className={s.postList} aria-label="Inline comments to post">
              {kept.map((c) => (
                <li key={c.id}>
                  <code title={c.path}>
                    {base(c.path)}:{c.line}
                  </code>
                  <span>{c.body}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className={s.muted}>None.</p>
          )}
        </div>
        {stale ? (
          <div className={s.note} role="note">
            The AI reviewed {shortSha(report.sha)}. The PR has newer commits since.
          </div>
        ) : null}
        {suggested ? <p className={s.muted}>The AI suggested {suggested}.</p> : null}
        {event === 'approve' ? (
          <p className={s.muted}>Approving doesn&apos;t merge. Merging stays yours on {detail.hostName}.</p>
        ) : null}
        {queued ? (
          <p className={s.muted} role="status">
            You&apos;re offline. The review waits in the Outbox and posts when you send it from there.
          </p>
        ) : null}
        {error ? (
          <p className={s.error} role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

/** Hiding removes the PR's checkout: this says which folder and how much space it frees. */
export function HideDialog({ detail, onClose }: { detail: ReviewDetail; onClose: () => void }) {
  const act = useCodeReview((x) => x.act);
  const [busy, setBusy] = useState(false);
  const c = detail.checkout;
  const size = mbOf(c.bytes);
  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      width={560}
      title={`Hide #${detail.number}?`}
      description={`Moves it to Hidden and removes its checkout. It comes back when you're asked to review it again. Nothing changes on ${detail.hostName}.`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            icon={<EyeOff />}
            loading={busy}
            onClick={async () => {
              setBusy(true);
              await act('codeReview.hide', { codeReviewId: detail.id });
              setBusy(false);
              onClose();
            }}
          >
            Hide
          </Button>
        </>
      }
    >
      <PrFields
        detail={detail}
        extra={
          <div className={s.field} style={{ gridColumn: '1 / -1' }}>
            <small>Checkout removed</small>
            <b>
              {c.path ? (
                <>
                  <code>{c.path}</code>
                  {size ? ` (${size})` : ''}
                </>
              ) : (
                'None yet'
              )}
            </b>
          </div>
        }
      />
    </Dialog>
  );
}
