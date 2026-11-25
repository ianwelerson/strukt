/**
 * Home's Needs you list, grouped by where each item comes from: your spaces, PR reviews, Work
 * and Home itself. Each group shows its first few with the rest a click away, and every action
 * goes straight to its item.
 */
import markUrl from '@strukt/brand/mark.svg?url';
import { Button, PanelRow, PhaseTicks, RowText } from '@strukt/ui-kit';
import { GitPullRequest } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useCodeReview } from '../codereview/useCodeReview';
import { STATUS_LABEL, type Project, type Space } from '../data/sample';
import { trackLabel, trackOf } from '../data/track';
import { needsYouOf } from '../data/workspace';
import { openProjectSettings } from '../project/useProject';
import { askToRecreate, WORKFLOW_REMOVED } from '../settings/workflows/removed';
import { ProjectAvatar } from '../shell/Avatar';
import { WorkIcon } from '../shell/icons';
import { useUi } from '../store';
import { focusWorkItem } from '../work/focus';
import styles from './Home.module.css';
import type { NeedsYou } from './types';
import { useHome } from './useHome';

/** How many items a group shows before Show N more. */
export const GROUP_SHOWN = 3;

function Group({ label, items }: { label: string; items: ReactNode[] }) {
  const [all, setAll] = useState(false);
  if (!items.length) return null;
  const hidden = items.length - GROUP_SHOWN;
  return (
    <div role="group" aria-label={`${label}, ${items.length}`} className={styles.group}>
      <h3 className={styles.groupHead}>
        <span>{label}</span>
        <span className={styles.groupN}>{items.length}</span>
      </h3>
      {all || hidden <= 0 ? items : items.slice(0, GROUP_SHOWN)}
      {hidden > 0 ? (
        <button type="button" className={styles.groupMore} aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show ${hidden} more`}
        </button>
      ) : null}
    </div>
  );
}

/**
 * Spaces that wait on you without a card (a turn that ended, a failed setup). Each gets a row of
 * its own, so the list agrees with the Needs you count.
 */
export function waitingWithoutCard(spaces: Space[], needs: NeedsYou | undefined): Space[] {
  const carded = new Set(needs?.inbox.map((c) => c.spaceId).filter(Boolean));
  return spaces.filter((s) => !carded.has(s.id) && needsYouOf(s, {}) > 0);
}

export function NeedsYouList({
  needs: n,
  spaces,
  project,
  reviews,
  onReload,
  onChat,
}: {
  needs: NeedsYou;
  spaces: Space[];
  project: (id: string) => Project | undefined;
  /** Code Review is on: reviews open there. */
  reviews: boolean;
  onReload: () => void;
  onChat: () => void;
}) {
  const go = useUi((s) => s.go);
  // The plain-browser preview can't write: Dismiss waits for the app, like Start now.
  const preview = useHome((s) => s.preview);
  // Cards about a space count under your spaces, the same as the sidebar and the vital; cards
  // about a project or the app sit with Home's own.
  const card = (c: NeedsYou['inbox'][number]) => {
    const s = spaces.find((x) => x.id === c.spaceId);
    const p = s ? project(s.projectId) : c.projectId ? project(c.projectId) : undefined;
    const removed = c.about === WORKFLOW_REMOVED && c.projectId;
    return (
      <PanelRow key={c.cardId}>
        {p ? <ProjectAvatar project={p} size={24} /> : <HomeMark />}
        <RowText
          title={c.title}
          meta={
            <>
              {s ? <PhaseTicks steps={trackOf(s)} label={trackLabel(s)} /> : null}
              <span>
                {[
                  p?.name ?? 'Home',
                  removed
                    ? 'Workflow'
                    : c.kind === 'question'
                      ? 'Question'
                      : c.kind === 'todo'
                        ? 'To-do'
                        : 'Card',
                ].join(', ')}
              </span>
            </>
          }
        />
        {removed ? (
          <>
            <Button
              size="sm"
              variant="ghost"
              disabled={preview}
              onClick={() =>
                void window.strukt
                  ?.write('inbox.dismiss', { cardId: c.cardId })
                  .then(onReload)
                  .catch(onReload)
              }
            >
              Dismiss
            </Button>
            <Button
              size="sm"
              onClick={() => {
                askToRecreate(c.cardId);
                openProjectSettings(c.projectId!, 'workflow');
              }}
            >
              Make a new workflow from it
            </Button>
          </>
        ) : c.spaceId ? (
          <Button
            size="sm"
            aria-label={`Open ${c.space ?? 'the space'}`}
            onClick={() => go({ space: c.spaceId! })}
          >
            Open space
          </Button>
        ) : null}
      </PanelRow>
    );
  };
  const bare = waitingWithoutCard(spaces, n).map((s) => {
    const p = project(s.projectId);
    return (
      <PanelRow key={`space-${s.id}`}>
        {p ? <ProjectAvatar project={p} size={24} /> : <HomeMark />}
        <RowText
          title={s.title}
          meta={
            <>
              <PhaseTicks steps={trackOf(s)} label={trackLabel(s)} />
              <span>{[p?.name, STATUS_LABEL[s.status]].filter(Boolean).join(', ')}</span>
            </>
          }
        />
        <Button size="sm" aria-label={`Open ${s.title}`} onClick={() => go({ space: s.id })}>
          Open space
        </Button>
      </PanelRow>
    );
  });
  const fromSpaces = [...n.inbox.filter((c) => c.spaceId).map(card), ...bare];
  const fromApp = n.inbox.filter((c) => !c.spaceId).map(card);
  const fromReviews = n.reviews.map((r) => (
    <PanelRow key={r.codeReviewId}>
      <span className={styles.rowIcon}>
        <GitPullRequest size={14} aria-hidden="true" />
      </span>
      <RowText title={r.title} meta={<span>{`${r.repo} #${r.number}`}</span>} />
      {reviews ? (
        <Button
          size="sm"
          aria-label={`Review #${r.number}`}
          onClick={() => {
            useCodeReview.getState().select(r.codeReviewId);
            go({ view: 'reviews' });
          }}
        >
          Review it
        </Button>
      ) : null}
    </PanelRow>
  ));
  const fromWork = n.work.map((w) => (
    <PanelRow key={w.cardId}>
      <span className={styles.rowIcon}>
        <WorkIcon />
      </span>
      <RowText title={w.title} meta={<span>{[w.key ?? 'Work', w.why].filter(Boolean).join(', ')}</span>} />
      <Button
        size="sm"
        aria-label={`Show ${w.key ?? w.title} in Work`}
        onClick={() => {
          focusWorkItem(w.cardId);
          go({ view: 'work' });
        }}
      >
        Show in Work
      </Button>
    </PanelRow>
  ));
  const fromHome = n.home.map((h) => (
    <PanelRow key={h.actionId}>
      <HomeMark />
      <RowText title={h.title} meta={<span>Waiting for your confirmation</span>} />
      <Button size="sm" onClick={onChat}>
        Open the chat
      </Button>
    </PanelRow>
  ));
  return (
    <>
      <Group label="From your spaces" items={fromSpaces} />
      <Group label="Reviews" items={fromReviews} />
      <Group label="Work" items={fromWork} />
      <Group label="Home and projects" items={[...fromApp, ...fromHome]} />
    </>
  );
}

/** Home's own mark, for items that come from Home rather than a project. */
export function HomeMark() {
  return (
    <span className={styles.homeMark} aria-hidden="true">
      <img src={markUrl} width={12} height={12} alt="" />
    </span>
  );
}
