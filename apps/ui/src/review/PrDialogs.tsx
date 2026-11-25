import { Button, Dialog, Input, Meta } from '@strukt/ui-kit';
import { GitPullRequest, ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useWorkspace } from '../data/workspace';
import { useUi } from '../store';
import styles from './Review.module.css';
import { unmetForReady } from './readiness';
import type { PrDraft, PrView, Review } from './types';
import { bumpReview, errorText, usePrHistory, write } from './usePr';
import { PromptField } from '../ai/PromptField';

/** Mounts the PR dialogs while one is open (Open a draft PR, Mark ready). */
export function PrDialogs() {
  const dialog = useUi((s) => s.dialog);
  if (dialog?.kind === 'openPr') return <OpenPrDialog key={dialog.spaceId} spaceId={dialog.spaceId} />;
  if (dialog?.kind === 'markReady') return <MarkReadyDialog key={dialog.spaceId} spaceId={dialog.spaceId} />;
  if (dialog?.kind === 'newIteration')
    return <NewIterationDialog key={dialog.spaceId} spaceId={dialog.spaceId} />;
  if (dialog?.kind === 'push')
    return <PushDialog key={dialog.spaceId} spaceId={dialog.spaceId} update={dialog.update} />;
  if (dialog?.kind === 'confirmRequirement')
    return <ConfirmRequirementDialog spaceId={dialog.spaceId} requirement={dialog.requirement} />;
  if (dialog?.kind === 'installBrowser') return <InstallBrowserDialog />;
  if (dialog?.kind === 'uploadEvidence')
    return (
      <ConfirmDialog
        title="Upload evidence to the PR?"
        description="The screenshots at each size, and the recording if there is one, go into the PR description through the code host. Nothing is committed."
        action="Upload evidence"
        run={() => write('verify.uploadEvidence', { spaceId: dialog.spaceId })}
      />
    );
  return null;
}

/**
 * Open a draft PR, as in the mock: title, description drafted for you, base, commits, ticket,
 * and the local checks the push waits for. Opening it is an external action, so it only
 * happens when you click Open draft PR here (or answer the card).
 */
function OpenPrDialog({ spaceId }: { spaceId: string }) {
  const close = () => useUi.getState().openDialog(null);
  const space = useWorkspace((s) => s.spaces.find((x) => x.id === spaceId));
  const [draft, setDraft] = useState<PrDraft | null>(null);
  const [reviewed, setReviewed] = useState(true);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [runChecks, setRunChecks] = useState(true);
  const [busy, setBusy] = useState(false);
  const [failed, setError] = useState<string | null>(null);
  // No engine to draft it (sample data): say so instead of drafting forever.
  const error = failed ?? (window.strukt ? null : 'Open this space in the Strukt app to do that.');
  useEffect(() => {
    let live = true;
    const b = window.strukt;
    if (!b) return;
    b.query<PrDraft>('prs.draft', { spaceId })
      .then((d) => {
        if (!live) return;
        setDraft(d);
        setTitle(d.title);
        setBody(d.body);
      })
      .catch((e: unknown) => live && setError(errorText(e)));
    b.query<Review[]>('reviews.list', { spaceId })
      .then(
        (r) =>
          live &&
          setReviewed(r.some((x) => x.status === 'done' && !x.findings.some((f) => f.state === 'open'))),
      )
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [spaceId]);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await write('prs.open', {
        spaceId,
        title: title.trim(),
        body,
        runChecks,
        ...(draft?.base ? { base: draft.base } : {}),
      });
      bumpReview();
      useUi.getState().setOverview(spaceId, true);
      close();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const host = draft?.host?.name ?? 'code host';
  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : close())}
      width={760}
      title="Open a draft PR"
      description={
        draft ? (
          <Meta>
            <b>{space?.title}</b>
            <span>
              <code>{draft.head}</code> → <code>{draft.base}</code>
            </span>
          </Meta>
        ) : error ? null : (
          'Drafting the description…'
        )
      }
      footer={
        <div className={styles.foot}>
          <span className={styles.left}>
            <GitPullRequest size={14} aria-hidden /> Opened as a draft from your {host} account
          </span>
          <Button onClick={close}>Cancel</Button>
          <Button
            variant="primary"
            icon={<GitPullRequest size={14} />}
            loading={busy}
            disabled={!draft || !title.trim() || !draft.host}
            onClick={() => void submit()}
          >
            Open draft PR
          </Button>
        </div>
      }
    >
      <div className={styles.form}>
        {!reviewed ? (
          <div className={styles.hint}>
            <span>
              <ShieldCheck size={16} aria-hidden />
            </span>
            <span>No review since the last change. Review first?</span>
            <Button
              size="sm"
              onClick={() => {
                void write('reviews.run', { spaceId }).then(bumpReview, () => {});
                useUi.getState().setOverview(spaceId, true);
                close();
              }}
            >
              Review first
            </Button>
          </div>
        ) : null}
        <label>
          <span className={styles.label}>Title</span>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Title" />
        </label>
        <label>
          <span className={styles.label}>Description{draft?.source === 'ai' ? ' (drafted by AI)' : ''}</span>
          <PromptField value={body} onChange={(e) => setBody(e.target.value)} aria-label="Description" />
        </label>
        <div className={styles.grid}>
          <div className={styles.field}>
            <small>Base</small>
            <b>{draft?.base ?? '…'}</b>
          </div>
          <div className={styles.field}>
            <small>Commits</small>
            <b>
              {draft
                ? draft.commits === 1
                  ? 'One commit'
                  : `${draft.commits} commits (the one-commit rule may ask to squash)`
                : '…'}
            </b>
          </div>
          <div className={styles.field}>
            <small>Ticket</small>
            <b>{draft?.ticket ? `${draft.ticket}, comment with the PR link at wrap-up` : 'None'}</b>
          </div>
          <div className={styles.field}>
            <small>Code host</small>
            <b>{draft?.host?.name ?? 'Not connected'}</b>
          </div>
        </div>
        {draft?.noChecks ? (
          <div className={styles.banner} role="note">
            No checks set for this project. The push goes as it is.
          </div>
        ) : (
          <label className={styles.check}>
            <input type="checkbox" checked={runChecks} onChange={(e) => setRunChecks(e.target.checked)} />
            <span>
              <b>Run local checks before pushing</b>
              <small>
                {draft ? (
                  <Meta>
                    {draft.checks || 'Its checks'}
                    {draft.checksPassed ? 'already passed on this commit' : 'the push waits until they pass'}
                  </Meta>
                ) : (
                  'The push waits until they pass'
                )}
              </small>
            </span>
          </label>
        )}
        {error ? <ErrorWithLines text={error} /> : null}
      </div>
    </Dialog>
  );
}

/** An error, with a failed command's last lines (after "Last lines:") in their own block. */
export function ErrorWithLines({ text }: { text: string }) {
  const [message, lines] = text.split('\n\nLast lines:\n');
  return (
    <div className={styles.error} role="alert">
      {message}
      {lines ? (
        <pre className={styles.tail} aria-label="Last lines">
          {lines}
        </pre>
      ) : null}
    </div>
  );
}

/**
 * Your push, for a project with no checks: Strukt never pushes it on its own, so this runs only
 * when you confirm it here. With an open PR it pushes the newer commits to it.
 */
function PushDialog({ spaceId, update }: { spaceId: string; update: boolean }) {
  const branch = useWorkspace((s) => s.spaces.find((x) => x.id === spaceId)?.branch);
  const name = branch ?? 'the branch';
  return (
    <ConfirmDialog
      title={update ? `Push newer commits to the PR?` : `Push ${name}?`}
      description={
        update
          ? `Pushes ${name} to its open PR as it is, replacing the remote branch safely. No checks set for this project.`
          : `Pushes ${name} to the project's remote as it is. No checks set for this project.`
      }
      action="Push"
      run={() => (update ? write('prs.update', { spaceId }) : write('spaces.push', { spaceId }))}
    />
  );
}

/** Marking a PR ready is always yours: this only runs when you confirm it here. */
function MarkReadyDialog({ spaceId }: { spaceId: string }) {
  const close = () => useUi.getState().openDialog(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // What still stands in the way, read fresh when the dialog opens.
  const [unmet, setUnmet] = useState<string[]>([]);
  useEffect(() => {
    const b = window.strukt;
    if (!b) return;
    let live = true;
    void Promise.all([
      b.query<PrView>('prs.view', { spaceId }).catch(() => null),
      b.query<Review[]>('reviews.list', { spaceId }).catch(() => null),
    ]).then(([view, reviews]) => live && setUnmet(unmetForReady(view, reviews)));
    return () => {
      live = false;
    };
  }, [spaceId]);
  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : close())}
      title="Mark the PR ready for review?"
      description="Reviewers get notified on the code host. Strukt never does this by itself."
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button
            variant={unmet.length ? 'danger' : 'primary'}
            loading={busy}
            onClick={() => {
              setBusy(true);
              void write('prs.markReady', { spaceId })
                .then(() => {
                  bumpReview();
                  close();
                })
                .catch((e: unknown) => setError(errorText(e)))
                .finally(() => setBusy(false));
            }}
          >
            {unmet.length ? 'Mark ready anyway' : 'Mark ready'}
          </Button>
        </>
      }
    >
      {unmet.length ? (
        <div className={styles.unmet} role="note">
          <b>Still open</b>
          <ul>
            {unmet.map((u) => (
              <li key={u}>{u}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {error ? (
        <div className={styles.error} role="alert">
          {error}
        </div>
      ) : null}
    </Dialog>
  );
}

/**
 * Starts the space's next iteration. After a merged PR the space moves to a new branch from its
 * base, so the next PR holds only the new work. With the PR still open, the work goes on it.
 */
function NewIterationDialog({ spaceId }: { spaceId: string }) {
  const close = () => useUi.getState().openDialog(null);
  const space = useWorkspace((s) => s.spaces.find((x) => x.id === spaceId));
  const last = usePrHistory(spaceId)[0];
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const iteration = (space?.engine?.iteration ?? 1) + 1;
  const base = space?.engine?.base ?? 'its base';
  const description = !last
    ? 'The work goes back to building.'
    : last.state === 'merged'
      ? `#${last.number} merged into ${last.base}. This space moves to a new branch from ${base}, so the next PR holds only the new work.`
      : last.state === 'open'
        ? `#${last.number} is still open. The new work goes on it.`
        : `#${last.number} was closed. The next PR opens from ${space?.branch ?? 'this branch'}.`;
  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : close())}
      title={last?.state === 'open' ? `Start iteration ${iteration}?` : 'Start a new PR?'}
      description={description}
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button
            variant="primary"
            loading={busy}
            onClick={() => {
              setBusy(true);
              setError(null);
              void write('prs.newIteration', { spaceId, ...(note.trim() ? { note: note.trim() } : {}) })
                .then(() => {
                  bumpReview();
                  void useWorkspace.getState().refresh();
                  close();
                })
                .catch((e: unknown) => setError(errorText(e)))
                .finally(() => setBusy(false));
            }}
          >
            Start iteration {iteration}
          </Button>
        </>
      }
    >
      <div className={styles.form}>
        {last?.state === 'merged' ? (
          <div className={`${styles.grid} ${styles.three}`}>
            <div className={styles.field}>
              <small>Merged</small>
              <b>#{last.number}</b>
            </div>
            <div className={styles.field}>
              <small>New branch from</small>
              <b>{base}</b>
            </div>
            <div className={styles.field}>
              <small>Iteration</small>
              <b>{iteration}</b>
            </div>
          </div>
        ) : null}
        <label>
          <span className={styles.label}>What&apos;s left to do</span>
          <PromptField
            value={note}
            onChange={(e) => setNote(e.target.value)}
            aria-label="What's left to do"
            placeholder="What QA found, or what changed. Sent to the AI as the iteration starts."
          />
        </label>
        {error ? (
          <div className={styles.error} role="alert">
            {error}
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}

/** A write behind a confirm, with its own busy and error state. */
function ConfirmDialog({
  title,
  description,
  action,
  run,
}: {
  title: string;
  description: string;
  action: string;
  run: () => Promise<unknown>;
}) {
  const close = () => useUi.getState().openDialog(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : close())}
      title={title}
      description={description}
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button
            variant="primary"
            loading={busy}
            onClick={() => {
              setBusy(true);
              setError(null);
              void run()
                .then(() => {
                  bumpReview();
                  close();
                })
                .catch((e: unknown) => setError(errorText(e)))
                .finally(() => setBusy(false));
            }}
          >
            {action}
          </Button>
        </>
      }
    >
      {error ? (
        <div className={styles.error} role="alert">
          {error}
        </div>
      ) : null}
    </Dialog>
  );
}

/** The preview check and the visual match pass without running only after this, for one commit. */
function ConfirmRequirementDialog({
  spaceId,
  requirement,
}: {
  spaceId: string;
  requirement: 'preview' | 'visual_match';
}) {
  return requirement === 'preview' ? (
    <ConfirmDialog
      title="Skip the preview check for this commit?"
      description="Confirm this commit changes nothing you can see. A new commit is checked again."
      action="No visual change"
      run={() => write('verify.confirm', { spaceId, requirement })}
    />
  ) : (
    <ConfirmDialog
      title="Accept the difference from the reference?"
      description="Confirm the difference from the design reference is intended for this commit. A new commit is compared again."
      action="The difference is intended"
      run={() => write('verify.confirm', { spaceId, requirement })}
    />
  );
}

/** Downloading the checks browser is yours to start. */
function InstallBrowserDialog() {
  return (
    <ConfirmDialog
      title="Install the checks browser?"
      description="Downloads Strukt's own headless Chromium, about 100 MB, into Strukt's data folder. It never touches your own browser."
      action="Install"
      run={() => write('verify.installBrowser', {})}
    />
  );
}
