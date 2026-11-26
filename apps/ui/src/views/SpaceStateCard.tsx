import { Button } from '@strukt/ui-kit';
import { Card } from './SpaceOverview';
import { ArchiveRestore, FileDiff, GitMerge, RotateCcw, RotateCw, ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import type { Space } from '../data/sample';
import { useWorkspace } from '../data/workspace';
import { useUi } from '../store';
import shell from '../shell/Shell.module.css';
import styles from './SpaceOverview.module.css';

/** Setup steps as you read them while a space is being made. */
export const STEP_LABEL: Record<string, string> = {
  base: 'Getting the base branch',
  worktree: 'Making the folder and branch',
  dependencies: 'Cloning dependencies',
  files: 'Copying files and setting ports',
  notes: 'Writing the notes folder',
  setup: 'Running the setup command',
  ready: 'Almost ready',
};

const SETUP_STEPS = ['base', 'worktree', 'dependencies', 'files', 'notes', 'setup'];

/** Which state board a space's Overview opens with, if any. */
export function stateBoard(
  space: Pick<Space, 'status' | 'engine'>,
): 'setup' | 'failed' | 'archived' | 'merged' | null {
  const st = space.engine?.status;
  if (st === 'archived') return 'archived';
  if (st === 'setting_up' || space.status === 'setup') return 'setup';
  if (st === 'blocked' || space.status === 'blocked') return 'failed';
  if (space.status === 'done') return 'merged';
  return null;
}

/**
 * The card at the top of a space's Overview while it can't be worked on (Window v3): setting up
 * with its step, setup failed with its log and Retry setup, archived with Restore, and merged with
 * New PR for the next iteration. Strukt never merges: the PR merged on the code host.
 */
export function SpaceStateCard({ space }: { space: Space }) {
  const board = stateBoard(space);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = useWorkspace((s) => s.source === 'engine');
  const run = (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    void fn()
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
  };
  if (!board) return null;
  const review = space.engine?.sealedReview;
  if (board === 'failed' && review) return <SealedReviewCard space={space} review={review} live={live} />;
  if (board === 'setup') {
    const step = space.engine?.setupStep ?? 'base';
    const at = Math.max(0, SETUP_STEPS.indexOf(step));
    return (
      <Card
        title="Setting up"
        right={`Step ${Math.min(at + 1, SETUP_STEPS.length)} of ${SETUP_STEPS.length}`}
      >
        <div className={styles.stateRow} role="status">
          <span className={shell.spinner} aria-hidden="true" />
          <span>{STEP_LABEL[step] ?? 'Setting up'}. AI and Editor open here when it is ready.</span>
        </div>
      </Card>
    );
  }
  if (board === 'failed')
    return (
      <Card title="Setup failed">
        <pre className={shell.setupError}>{space.engine?.setupError ?? 'The setup stopped.'}</pre>
        <p className={styles.mut}>Only this space is affected. Fix the cause, then run the setup again.</p>
        {error ? <p className={styles.heavyErr}>{error}</p> : null}
        <div>
          <Button
            variant="primary"
            size="sm"
            icon={<RotateCw size={14} />}
            loading={busy}
            disabled={!live}
            title={live ? undefined : 'Open Strukt connected to its engine to retry'}
            onClick={() => run(() => useWorkspace.getState().retrySpace(space.id))}
          >
            Retry setup
          </Button>
        </div>
      </Card>
    );
  if (board === 'archived')
    return (
      <Card title="Archived">
        <p className={styles.mut}>
          Its uncommitted work and branch are kept. Restore makes a new folder with new ports.
        </p>
        {error ? <p className={styles.heavyErr}>{error}</p> : null}
        <div>
          <Button
            variant="primary"
            size="sm"
            icon={<ArchiveRestore size={14} />}
            loading={busy}
            disabled={!live}
            title={live ? undefined : 'Open Strukt connected to its engine to restore'}
            onClick={() => run(() => useWorkspace.getState().restoreSpace(space.id))}
          >
            Restore
          </Button>
        </div>
      </Card>
    );
  const pr = space.engine?.pr?.key;
  return (
    <Card title="Merged">
      <div className={styles.stateRow}>
        <GitMerge size={16} aria-hidden="true" />
        <span>
          {pr ? `PR ${pr} merged. ` : 'Its work is merged. '}More to do, or the ticket came back? Start a new
          PR here. It starts on a new branch from the base.
        </span>
      </div>
      <div>
        <Button
          variant="primary"
          size="sm"
          icon={<RotateCcw size={14} />}
          disabled={!live}
          title={live ? undefined : 'Open Strukt connected to its engine to start a new PR'}
          onClick={() => useUi.getState().openDialog({ kind: 'newIteration', spaceId: space.id })}
        >
          New PR
        </Button>
      </div>
    </Card>
  );
}

/**
 * A branch that changes files only you may change (editor tasks and settings, agent settings and
 * hooks, MCP servers, rules). They act outside the sandbox once the space opens, so it waits for
 * you: check what changed, then open it at exactly that commit.
 */
function SealedReviewCard({
  space,
  review,
  live,
}: {
  space: Space;
  review: { sha: string; files: string[] };
  live: boolean;
}) {
  const [diff, setDiff] = useState<string | null>(null);
  const [busy, setBusy] = useState<'diff' | 'open' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const showChanges = () => {
    const bridge = typeof window !== 'undefined' ? window.strukt : undefined;
    if (!bridge) return setError('Open the Strukt app to see the changes.');
    setBusy('diff');
    setError(null);
    void bridge
      .query<{ diff: string }>('spaces.sealedChanges', { spaceId: space.id })
      .then((r) => setDiff(r.diff || 'No changes left in these files.'))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(null));
  };
  const open = () => {
    setBusy('open');
    setError(null);
    void useWorkspace
      .getState()
      .openReviewedSpace(space.id, review.sha)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(null));
  };
  return (
    <Card title="Check before opening" right={<ShieldAlert size={14} aria-hidden="true" />}>
      <p className={styles.mut}>
        This branch changes files only you may change. Once the space opens, they run outside the agent&apos;s
        sandbox.
      </p>
      <ul className={styles.sealedFiles}>
        {review.files.map((f) => (
          <li key={f}>
            <code>{f}</code>
          </li>
        ))}
      </ul>
      {diff !== null ? <pre className={shell.setupError}>{diff}</pre> : null}
      {error ? <p className={styles.heavyErr}>{error}</p> : null}
      <div className={styles.sealedActions}>
        <Button
          size="sm"
          icon={<FileDiff size={14} />}
          loading={busy === 'diff'}
          disabled={!live || busy !== null}
          onClick={showChanges}
        >
          {diff === null ? 'Show changes' : 'Read again'}
        </Button>
        <Button
          variant="primary"
          size="sm"
          loading={busy === 'open'}
          disabled={!live || diff === null || busy !== null}
          title={diff === null ? 'Check the changes first' : undefined}
          onClick={open}
        >
          Open anyway
        </Button>
      </div>
      <p className={styles.mut}>
        Opens commit <code>{review.sha.slice(0, 7)}</code> only. If the branch moves, Strukt asks again.
      </p>
    </Card>
  );
}
