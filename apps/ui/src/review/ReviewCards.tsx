import {
  Button,
  CheckChips,
  CommentRow,
  FindingRow,
  RequirementList,
  IconButton,
  Pill,
  type Tone,
  type RequirementRow,
  type RequirementTone,
} from '@strukt/ui-kit';
import {
  GitPullRequest,
  Paperclip,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Square,
  Upload,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { PR_STATES, spaceState, STATE_WORD, useStateFacts, type SpaceState } from '../data/spaceState';
import { useWorkspace } from '../data/workspace';
import { openInEditor } from '../editor/EditorFrames';
import { openProjectSettings } from '../project/useProject';
import card from '../project/Project.module.css';
import { useUi } from '../store';
import { TravelPill } from '../travel/TravelStatus';
import { useTravel } from '../travel/useTravel';
import styles from './Review.module.css';
import type { RequirementStatus, PrHistoryItem, WorkflowState } from './types';
import { ErrorWithLines } from './PrDialogs';
import { bumpReview, errorText, usePrHistory, useSpaceReview, write } from './usePr';
import { VerificationSection } from './Verification';

const TONE: Record<RequirementStatus, RequirementTone> = {
  passed: 'ok',
  skipped: 'ok',
  running: 'run',
  pending: 'no',
  waiting: 'wait',
  failed: 'bad',
};

/** One card of the space Overview, drawn like the project page's cards. */
function Section({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section className={card.card} aria-label={title}>
      <div className={card.ch}>
        <h2>{title}</h2>
        {right ? <div className={card.chR}>{right}</div> : null}
      </div>
      {children}
    </section>
  );
}

/** A PR's state in a word, and its tone. Merged reads as finished, not as a warning. */
export function prState(pr: Pick<PrHistoryItem, 'state' | 'draft'>): { label: string; tone: Tone } {
  if (pr.state === 'merged') return { label: 'Merged', tone: 'purple' };
  if (pr.state === 'closed') return { label: 'Closed', tone: 'muted' };
  return pr.draft ? { label: 'Draft', tone: 'muted' } : { label: 'Open', tone: 'green' };
}

const day = (at: number) => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/** The space's earlier PRs, one row each: number and title, iteration, where it went, and when. */
export function EarlierPrs({ items }: { items: PrHistoryItem[] }) {
  if (!items.length) return null;
  return (
    <div className={styles.earlier}>
      <h3 className={styles.label}>Earlier PRs</h3>
      <ul aria-label="Earlier PRs">
        {items.map((p) => {
          const st = prState(p);
          return (
            <li key={p.number}>
              <a href={p.url} target="_blank" rel="noreferrer" title={p.title}>
                <b>#{p.number}</b> {p.title}
              </a>
              <span className={styles.mut}>
                Iteration {p.iteration}, {p.state === 'merged' ? `into ${p.base} ` : ''}
                {day(p.updatedAt)}
              </span>
              <Pill tone={st.tone}>{st.label}</Pill>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** The phases of a space's workflow with each phase's requirements (the mock's Workflow section). */
export function WorkflowRequirements({ workflow }: { workflow: WorkflowState }) {
  const rows: RequirementRow[] = workflow.phases.map((p) => ({
    id: p.id,
    tone:
      p.status === 'done' || p.status === 'skipped'
        ? 'ok'
        : p.status === 'current'
          ? 'run'
          : p.status === 'hold'
            ? 'wait'
            : 'no',
    label: p.status === 'skipped' ? `${p.name} (skipped)` : p.name,
    reason:
      p.status === 'current' || p.status === 'hold' ? (
        <RequirementList
          rows={p.requirements.map((g) => ({
            id: g.requirement,
            tone: TONE[g.status],
            label: g.label,
            reason: g.reason,
          }))}
        />
      ) : undefined,
  }));
  return <RequirementList rows={rows} label={`${workflow.workflow.name} phases`} />;
}

/** What a held or unready space waits on, for Where it stands. Its Now is the bar's word. */
const HELD_ON: Partial<Record<SpaceState, string>> = {
  setup: 'Its setup',
  failed: 'You',
  check: 'Your check of the branch',
  memory: 'Free memory',
  paused: 'Free memory',
  usage: 'Your usage limit',
  offline: 'A connection',
  signin: 'You',
};

/**
 * The review half of the space Overview, as cards: where the space stands (now, what it waits
 * on, what comes next, the branch and the workflow's requirements), local checks, the AI review's
 * findings, the preview check, the PR with its checks and comments, and whether it is ready to
 * merge. Marking ready and merging stay yours.
 */
export function ReviewCards({
  spaceId,
  waitingOnYou = false,
  standsOnly = false,
}: {
  spaceId: string;
  waitingOnYou?: boolean;
  /** Setup failed: only where it stands, with none of the actions that need a ready space. */
  standsOnly?: boolean;
}) {
  const space = useWorkspace((s) => s.spaces.find((x) => x.id === spaceId));
  const facts = useStateFacts(spaceId);
  const state = space ? spaceState(space, facts) : undefined;
  const { workflow, pr: view, reviews, checks, verify, error, refresh } = useSpaceReview(spaceId);
  const openDialog = useUi((s) => s.openDialog);
  // With the editor off there is no frame to open a comment's file in (ADR 0035).
  const editorOff = useWorkspace((s) => !!s.spaces.find((x) => x.id === spaceId)?.editorOff);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const act = (key: string, path: Parameters<typeof write>[0], input: unknown) => {
    setBusy(key);
    setFailure(null);
    void write(path, input)
      .then(() => bumpReview())
      .catch((e: unknown) => setFailure(errorText(e)))
      .finally(() => setBusy(null));
  };
  const git = workflow?.git ?? null;
  const branch = useWorkspace((s) => s.spaces.find((x) => x.id === spaceId)?.branch ?? '');
  const projectId = useWorkspace((s) => s.spaces.find((x) => x.id === spaceId)?.projectId ?? null);
  // No checks set: the push and the PR are yours (ADR 0007, 9 November 2026).
  const noChecks = view?.noChecks === true;
  const review = reviews[0];
  const lastDone = reviews.find((r) => r.status === 'done');
  const open = (lastDone?.findings ?? []).filter((f) => f.state === 'open');
  const run = checks[0];
  const pr = view?.pr ?? null;
  const history = usePrHistory(spaceId);
  const earlier = history.filter((h) => h.number !== pr?.number);
  const iteration = useWorkspace((s) => s.spaces.find((x) => x.id === spaceId)?.engine?.iteration ?? 1);
  // A merged or closed PR ends the iteration: more work starts the next one, with its own PR.
  const ended = pr?.state === 'merged' || pr?.state === 'closed';
  const prOpen = pr?.state === 'open';
  // Without the engine (sample data) nothing will load: say so, never a lasting Loading….
  const engineOn = useWorkspace((s) => s.source === 'engine');
  const next =
    prOpen || pr?.state === 'merged'
      ? view!.next
      : (workflow?.next ?? (engineOn ? 'Loading…' : 'Not known yet'));

  const nextActions: ReactNode[] = [];
  if (workflow?.actions.includes('approve_plan'))
    nextActions.push(
      <Button
        key="plan"
        size="sm"
        variant="primary"
        loading={busy === 'advance'}
        onClick={() => act('advance', 'workflows.advance', { spaceId })}
      >
        Approve the plan
      </Button>,
    );
  if (workflow?.actions.includes('finish_phase'))
    nextActions.push(
      <Button
        key="finish"
        size="sm"
        loading={busy === 'advance'}
        onClick={() => act('advance', 'workflows.advance', { spaceId })}
      >
        Finish this phase
      </Button>,
    );
  const oneCommit = workflow?.phases
    .flatMap((p) => p.requirements)
    .find((g) => g.requirement === 'one_commit' && g.status === 'waiting');
  if (oneCommit && !prOpen)
    nextActions.push(
      <Button
        key="squash"
        size="sm"
        loading={busy === 'squash'}
        onClick={() => act('squash', 'prs.squash', { spaceId })}
      >
        Squash into one
      </Button>,
      <Button
        key="keep"
        size="sm"
        variant="ghost"
        onClick={() => act('approve', 'workflows.approve', { spaceId, requirement: 'one_commit' })}
      >
        Keep them
      </Button>,
    );
  // Visual checks pass without running only after you confirm, for this commit.
  const current = workflow?.phases[workflow.current]?.requirements ?? [];
  for (const g of current) {
    if (g.action === 'confirm' && (g.requirement === 'preview' || g.requirement === 'visual_match'))
      nextActions.push(
        <Button
          key={`confirm-${g.requirement}`}
          size="sm"
          variant="ghost"
          onClick={() =>
            openDialog({
              kind: 'confirmRequirement',
              spaceId,
              requirement: g.requirement as 'preview' | 'visual_match',
            })
          }
        >
          {g.requirement === 'preview' ? 'No visual change' : 'The difference is intended'}
        </Button>,
      );
    if (
      g.action === 'run' &&
      (g.requirement === 'preview' || g.requirement === 'visual_match') &&
      verify?.browser.installed
    )
      nextActions.push(
        <Button
          key={`run-${g.requirement}`}
          size="sm"
          loading={busy === 'vrun'}
          onClick={() => act('vrun', 'verify.run', { spaceId })}
        >
          Check again
        </Button>,
      );
  }
  if (view?.actions.includes('update_branch'))
    nextActions.push(
      <Button
        key="update"
        size="sm"
        loading={busy === 'update'}
        onClick={() => act('update', 'prs.updateBranch', { spaceId })}
      >
        Update branch
      </Button>,
    );
  if (view?.actions.includes('retarget') && view.retarget)
    nextActions.push(
      <Button
        key="retarget"
        size="sm"
        loading={busy === 'retarget'}
        onClick={() => act('retarget', 'prs.retarget', { spaceId })}
      >
        Move onto {view.retarget.to}
      </Button>,
    );
  if (view?.actions.includes('rerequest_review'))
    nextActions.push(
      <Button
        key="rerequest"
        size="sm"
        variant="primary"
        loading={busy === 'rerequest'}
        onClick={() => act('rerequest', 'prs.rerequestReview', { spaceId })}
      >
        Re-request review
      </Button>,
    );

  const ready: [string, boolean][] = [
    ['Review passed', Boolean(lastDone && !open.length)],
    ['PR open', Boolean(prOpen)],
    ['Checks green', pr?.checks.state === 'passing' || (Boolean(prOpen) && pr?.checks.state === 'none')],
    [
      'Comments resolved',
      Boolean(prOpen) && !view?.issues.some((i) => i.kind === 'comments' || i.kind === 'changes_requested'),
    ],
    ['No merge conflicts', Boolean(prOpen) && pr?.mergeable !== false],
  ];

  // Now, what it waits on and what comes next, in a line each.
  const phase = workflow?.phases[workflow.current];
  const waitingRequirement = current.find((g) => g.status === 'waiting' || g.status === 'failed');
  // The bar's state decides too: a space that waits on you or is held says so here as well.
  const asks = waitingOnYou || state === 'needs' || state === 'idle';
  const heldBy = state ? HELD_ON[state] : undefined;
  // The bar may know the PR is open before its details load (or with sample data).
  const inReview = prOpen || (state !== undefined && state !== 'closed' && PR_STATES.includes(state));
  // The PR's own words once it says more than open: Draft PR, PR approved, Changes requested.
  const now =
    pr?.state === 'merged' || state === 'merged'
      ? 'Merged'
      : pr?.state === 'closed' || state === 'closed'
        ? 'Closed'
        : inReview
          ? state && state !== 'pr' && PR_STATES.includes(state)
            ? STATE_WORD[state]
            : 'In review'
          : heldBy && state
            ? STATE_WORD[state]
            : (phase?.name ?? (asks ? 'Needs you' : 'Working'));
  const waitsOn = waitingOnYou
    ? 'You'
    : waitingRequirement
      ? waitingRequirement.label
      : inReview
        ? // Approved: merging is yours (Strukt never merges).
          state === 'approved'
          ? 'You'
          : 'Reviewers and CI'
        : asks
          ? 'You'
          : (heldBy ?? 'Nothing');
  const gitLine = git
    ? [
        `${git.ahead} commit${git.ahead === 1 ? '' : 's'} ahead of ${git.base}`,
        git.behind ? `${git.behind} behind` : null,
        git.dirty ? `${git.dirty} uncommitted file${git.dirty === 1 ? '' : 's'}` : null,
        `at ${git.sha.slice(0, 7)}`,
      ]
        .filter(Boolean)
        .join(', ')
    : null;

  const stands = (
    <Section
      title="Where it stands"
      right={
        standsOnly ? undefined : (
          <IconButton
            label="Check the PR now"
            icon={<RefreshCw size={14} />}
            onClick={() => {
              if (prOpen) act('refresh', 'prs.refresh', { spaceId });
              else act('refresh', 'workflows.check', { spaceId });
              refresh();
            }}
          />
        )
      }
    >
      <div className={styles.stripBox}>
        <dl className={styles.strip}>
          <div>
            <dt>Now</dt>
            <dd>{now}</dd>
          </div>
          <div>
            <dt>Waits on</dt>
            <dd>{waitsOn}</dd>
          </div>
          <div>
            <dt>Next</dt>
            <dd>{next}</dd>
          </div>
        </dl>
      </div>
      {nextActions.length && !standsOnly ? <div className={styles.fill}>{nextActions}</div> : null}
      {failure || error ? <ErrorWithLines text={(failure ?? error)!} /> : null}
      {git?.forcePushed ? (
        <div className={styles.banner} role="note">
          {git.base} was force-pushed. {git.inBase} commit{git.inBase === 1 ? ' is' : 's are'} already in it
          and {git.inBase === 1 ? "isn't" : "aren't"} counted as this space's work.
        </div>
      ) : null}
      <p className={styles.mut}>
        <code>{branch}</code> {gitLine ?? 'No commits yet.'}
      </p>
      {workflow && workflow.phases.length ? <WorkflowRequirements workflow={workflow} /> : null}
    </Section>
  );
  if (standsOnly) return stands;

  return (
    <>
      {stands}

      <Section
        title="Local checks"
        right={run ? `${statusWord(run.status)} on this Mac${run.flaky ? ', flaky' : ''}` : '—'}
      >
        {run ? (
          <>
            <RequirementList
              rows={run.commands.map((c, i) => ({
                id: `${i}`,
                tone:
                  c.status === 'passed'
                    ? 'ok'
                    : c.status === 'running'
                      ? 'run'
                      : c.status === 'queued' || c.status === 'skipped'
                        ? 'no'
                        : 'bad',
                label: <code>{c.command}</code>,
                reason: c.reason,
              }))}
            />
            {run.error ? <p className={styles.mut}>{run.error}</p> : null}
            {run.rewrote.length ? (
              <p className={styles.mut}>A check rewrote {run.rewrote.join(', ')}.</p>
            ) : null}
            {run.commands.find((c) => c.status === 'failed')?.tail ? (
              <pre className={styles.tail}>{run.commands.find((c) => c.status === 'failed')!.tail}</pre>
            ) : null}
          </>
        ) : noChecks ? (
          <p className={styles.mut}>No checks set for this project.</p>
        ) : (
          <p className={styles.mut}>Not run yet. Pushes wait until they pass on the exact commit.</p>
        )}
        <div className={styles.fill}>
          {noChecks && !run ? null : run && (run.status === 'running' || run.status === 'queued') ? (
            <Button
              size="sm"
              icon={<Square size={12} />}
              onClick={() => act('stop', 'checks.stop', { runId: run.id })}
            >
              Stop
            </Button>
          ) : (
            <Button
              size="sm"
              loading={busy === 'checks'}
              onClick={() => act('checks', 'checks.run', { spaceId })}
            >
              Run checks
            </Button>
          )}
        </div>
      </Section>

      <Section
        title="AI review"
        right={
          review?.status === 'running'
            ? 'running'
            : lastDone
              ? open.length
                ? `${open.length} findings`
                : 'passed'
              : 'none'
        }
      >
        {review?.status === 'running' ? (
          <p className={styles.mut}>Reviewing{review.kind === 'focused' ? ' what changed' : ''}…</p>
        ) : !lastDone ? (
          <>
            <p className={styles.mut}>No review since the last change.</p>
            <div className={styles.fill}>
              <Button
                size="sm"
                variant="default"
                icon={<ShieldCheck size={14} />}
                loading={busy === 'review'}
                onClick={() => act('review', 'reviews.run', { spaceId })}
              >
                Review changes
              </Button>
            </div>
          </>
        ) : open.length ? (
          <>
            {open.map((f) => (
              <FindingRow
                key={f.id}
                id={f.id}
                title={f.title}
                severity={f.severity}
                detail={f.detail}
                {...(f.file ? { location: `${f.file}${f.line ? `:${f.line}` : ''}` } : {})}
                actions={
                  <>
                    <Button
                      size="sm"
                      icon={<Paperclip size={12} />}
                      onClick={() => act(`send-${f.id}`, 'reviews.send', { spaceId, findingIds: [f.id] })}
                    >
                      Send to the AI
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        act(`dismiss-${f.id}`, 'reviews.dismiss', {
                          reviewId: lastDone.id,
                          findingId: f.id,
                        })
                      }
                    >
                      Dismiss
                    </Button>
                  </>
                }
              />
            ))}
            <div className={styles.fill}>
              <Button
                size="sm"
                icon={<Sparkles size={14} />}
                loading={busy === 'fixall'}
                onClick={() => act('fixall', 'reviews.send', { spaceId })}
              >
                Fix all with the AI
              </Button>
            </div>
          </>
        ) : (
          <p className={styles.ok}>✓ No findings, reviewed {lastDone.sha.slice(0, 7)}</p>
        )}
        {review?.status === 'error' ? (
          <p className={styles.mut}>The last review failed: {review.error}</p>
        ) : null}
      </Section>

      <Section
        title={history.length > 1 ? 'Pull requests' : 'Pull request'}
        right={iteration > 1 ? `iteration ${iteration}` : pr ? `#${pr.number}` : '—'}
      >
        <TravelPill area="spaces" />
        {noChecks && pr?.state !== 'merged' && pr?.state !== 'closed' ? (
          <div className={styles.banner} role="note" aria-label="No checks">
            <p className={styles.note}>
              No checks set for this project. Push and open the PR yourself when it&apos;s ready.
            </p>
            {projectId ? (
              <button
                type="button"
                className={styles.link}
                onClick={() => openProjectSettings(projectId, 'space')}
              >
                Set up checks
              </button>
            ) : null}
          </div>
        ) : null}
        {view?.outbox?.length ? (
          <div aria-label="Waiting in the Outbox">
            {view.outbox.map((o) => (
              <p key={o.id} className={styles.mut}>
                Waiting in the Outbox: {o.title}.
              </p>
            ))}
            <Button size="sm" onClick={() => useTravel.getState().setOutboxOpen(true)}>
              Open the Outbox
            </Button>
          </div>
        ) : null}
        {pr ? (
          <>
            <dl className={styles.kv}>
              <dt>PR</dt>
              <dd className={styles.ui}>
                <a href={pr.url} target="_blank" rel="noreferrer">
                  #{pr.number} {pr.state === 'open' ? (pr.draft ? 'draft' : 'ready') : pr.state} ↗
                </a>
              </dd>
              <dt>Branch</dt>
              <dd>{pr.head}</dd>
              <dt>Base</dt>
              <dd>{pr.base}</dd>
              {verify?.source ? (
                <>
                  <dt>Preview</dt>
                  <dd className={styles.ui}>
                    {verify.preview?.previewUrl && verify.preview.status !== 'waiting' ? (
                      <a href={verify.preview.previewUrl} target="_blank" rel="noreferrer">
                        {verify.preview.previewUrl.replace(/^https?:\/\//, '')} ↗
                      </a>
                    ) : (
                      'waiting for deploy…'
                    )}
                  </dd>
                </>
              ) : null}
              {pr.reviewers.length ? (
                <>
                  <dt>Reviewers</dt>
                  <dd className={styles.ui}>{pr.reviewers.map((r) => r.login).join(', ')}</dd>
                </>
              ) : null}
            </dl>
            {ended ? null : pr.checks.items.length ? (
              <CheckChips checks={pr.checks.items} />
            ) : (
              <p className={styles.mut}>
                {pr.checks.state === 'pending' ? 'Waiting for CI.' : 'No CI checks.'}
              </p>
            )}
            {view!.issues.map((i) => (
              <p key={i.kind} className={styles.mut}>
                {i.text}
              </p>
            ))}
            {pr.error ? <p className={styles.mut}>Couldn't read it just now: {pr.error}</p> : null}
            {noChecks && prOpen ? (
              <div className={styles.fill}>
                <Button
                  size="sm"
                  icon={<Upload size={14} />}
                  onClick={() => openDialog({ kind: 'push', spaceId, update: true })}
                >
                  Push newer commits…
                </Button>
              </div>
            ) : null}
            {ended ? (
              <>
                <p className={styles.mut}>
                  {pr.state === 'merged'
                    ? 'More to do, or the ticket came back? Start a new PR from here. It gets a fresh branch from the base.'
                    : 'More to do? Start a new PR from here.'}
                </p>
                <div className={styles.fill}>
                  <Button
                    size="sm"
                    variant="primary"
                    icon={<RotateCcw size={14} />}
                    onClick={() => openDialog({ kind: 'newIteration', spaceId })}
                  >
                    Start a new PR
                  </Button>
                </div>
              </>
            ) : null}
          </>
        ) : (
          <>
            <p className={styles.mut}>
              {earlier.length ? `No PR yet in iteration ${iteration}.` : 'No PR yet.'}
            </p>
            <div className={styles.fill}>
              {noChecks ? (
                <Button
                  size="sm"
                  icon={<Upload size={14} />}
                  aria-haspopup="dialog"
                  onClick={() => openDialog({ kind: 'push', spaceId, update: false })}
                >
                  Push without checks…
                </Button>
              ) : null}
              <Button
                size="sm"
                variant={lastDone && !open.length ? 'primary' : 'default'}
                icon={<GitPullRequest size={14} />}
                onClick={() => openDialog({ kind: 'openPr', spaceId })}
              >
                Open draft PR
              </Button>
            </div>
          </>
        )}
        <EarlierPrs items={earlier} />
      </Section>

      {verify && (verify.source || verify.preview) ? (
        <Section
          title="Preview check"
          right={verify.preview ? STATUS_WORD[verify.preview.status] : verify.sizes.length + ' sizes'}
        >
          <VerificationSection spaceId={spaceId} view={verify} busy={busy} act={act} />
        </Section>
      ) : null}

      {view?.comments.length ? (
        <Section title="Comments" right={`${view.comments.length}`}>
          {view.comments.map((c) => (
            <CommentRow
              key={c.id}
              author={c.author}
              {...(c.path
                ? {
                    where: `${c.path}${c.line ? `:${c.line}` : ''}`,
                    // The comment's file at its line, in the space's editor.
                    ...(editorOff
                      ? {}
                      : {
                          onOpen: () => {
                            void useWorkspace.getState().setMode(spaceId, 'editor');
                            openInEditor(spaceId, c.path!, c.line);
                          },
                        }),
                  }
                : {})}
            >
              {c.body}
            </CommentRow>
          ))}
        </Section>
      ) : null}

      <Section title="Ready to merge?">
        <RequirementList rows={ready.map(([t, ok]) => ({ id: t, tone: ok ? 'ok' : 'no', label: t }))} />
        <p className={styles.mut}>Marking ready and merging are always yours.</p>
      </Section>
    </>
  );
}

const STATUS_WORD: Record<string, string> = {
  waiting: 'waiting',
  running: 'running',
  passed: 'passed',
  failed: 'failed',
  error: 'needs you',
  stopped: 'stopped',
};

const statusWord = (s: string) =>
  ({
    queued: 'waiting',
    running: 'running',
    passed: 'passed',
    failed: 'failed',
    stopped: 'stopped',
    timed_out: 'timed out',
    error: 'did not run',
  })[s] ?? s;
