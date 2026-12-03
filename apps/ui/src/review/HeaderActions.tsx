import { Button, PhaseProgress } from '@strukt/ui-kit';
import { shortcutKeys } from '@strukt/shared/browser';
import { GitPullRequest, RotateCcw, ShieldCheck } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import styles from './Review.module.css';
import { useUi } from '../store';
import type { PrView, Review } from './types';
import { unmetForReady } from './readiness';
import { bumpReview, useWorkflow, write } from './usePr';

/** The phase bars, the phase name and "1 of 6" at the top of the AI panel, for spaces with phases. */
export function PhaseStepper({ spaceId }: { spaceId: string }) {
  const state = useWorkflow(spaceId);
  if (!state || !state.phases.length) return null;
  return (
    <PhaseProgress
      variant="stepper"
      phases={state.phases.map((p) => ({ name: p.name, status: p.status }))}
      {...(state.finished ? { label: state.phases.at(-1)!.name } : {})}
    />
  );
}

/**
 * Mark ready, gated (Window v3): while something stands in the way (CI, the AI review, open
 * comments) the reason shows beside it and it is not the primary; then it becomes the primary. The plan
 * keeps it usable all along: it always asks first, says what is still open, and only you mark a PR ready.
 */
export function MarkReady({ unmet, onClick }: { unmet: string[]; onClick: () => void }) {
  const why = unmet[0];
  const id = useId();
  return (
    <>
      {why ? (
        <span id={id} className={styles.requirement}>
          {why}
        </span>
      ) : null}
      <Button
        size="sm"
        variant={why ? 'default' : 'primary'}
        aria-describedby={why ? id : undefined}
        title={why ? unmet.join('. ') : 'Asks first, then the code host tells the reviewers'}
        onClick={onClick}
      >
        Mark ready…
      </Button>
    </>
  );
}

/**
 * The space header's Review, PR and Mark ready buttons, as in the mock. Mark ready asks first;
 * opening a PR goes through its dialog.
 */
/** The engine events that change what the header shows for a space. */
const SPACE_PR_EVENTS = /^(pr|ci|review|workflow)\.|^space\.iteration_started$/;

export function ReviewHeaderActions({ spaceId }: { spaceId: string }) {
  const [view, setView] = useState<PrView | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [passed, setPassed] = useState(false);
  const [reviews, setReviews] = useState<Review[] | null>(null);
  const showOverview = useUi((s) => s.setOverview);
  const openDialog = useUi((s) => s.openDialog);
  useEffect(() => {
    let live = true;
    const b = window.strukt;
    if (!b) return;
    const load = () => {
      void b
        .query<PrView>('prs.view', { spaceId })
        .then((v) => live && setView(v))
        .catch(() => {});
      void b
        .query<Review[]>('reviews.list', { spaceId })
        .then((r) => {
          if (!live) return;
          setReviewing(r[0]?.status === 'running');
          setReviews(r);
          const done = r.find((x) => x.status === 'done');
          setPassed(Boolean(done && !done.findings.some((f) => f.state === 'open')));
        })
        .catch(() => {});
    };
    load();
    // Re-read when this space's PR, checks or reviews change, and every 30 s for anything no event
    // names (a PR changed on the code host between the engine's own reads).
    const off = b.onEngineEvent?.((e) => {
      if (e.subjectId === spaceId && SPACE_PR_EVENTS.test(e.type)) load();
    });
    const timer = setInterval(load, 30_000);
    return () => {
      live = false;
      off?.();
      clearInterval(timer);
    };
  }, [spaceId]);
  const pr = view?.pr?.state === 'open' ? view.pr : null;
  // This iteration's PR merged or closed: the next PR starts a new iteration.
  const ended = view?.pr && view.pr.state !== 'open' ? view.pr : null;
  const keys = shortcutKeys('prPanel');
  return (
    <>
      <Button
        size="sm"
        icon={<ShieldCheck size={14} />}
        loading={reviewing}
        title="AI review of this space's changes"
        onClick={() => {
          showOverview(spaceId, true);
          void write('reviews.run', { spaceId }).then(bumpReview, () => bumpReview());
        }}
      >
        Review
      </Button>
      {ended ? (
        <Button
          size="sm"
          icon={<RotateCcw size={14} />}
          title={`#${ended.number} ${ended.state}. Start a new PR in this space`}
          onClick={() => openDialog({ kind: 'newIteration', spaceId })}
        >
          New PR
        </Button>
      ) : pr ? (
        <Button
          size="sm"
          icon={<GitPullRequest size={14} />}
          title={`PR status, checks and comments (${keys})`}
          onClick={() => showOverview(spaceId, true)}
        >
          #{pr.number}
        </Button>
      ) : (
        <Button
          size="sm"
          variant={passed ? 'primary' : 'default'}
          icon={<GitPullRequest size={14} />}
          title={`Open a draft PR (${keys})`}
          onClick={() => openDialog({ kind: 'openPr', spaceId })}
        >
          Open a draft PR
        </Button>
      )}
      {pr?.draft ? (
        <MarkReady
          unmet={unmetForReady(view, reviews)}
          onClick={() => openDialog({ kind: 'markReady', spaceId })}
        />
      ) : null}
    </>
  );
}
