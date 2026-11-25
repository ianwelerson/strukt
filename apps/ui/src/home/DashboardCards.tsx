/**
 * The project chat's dashboard cards (D18.7): the Dashboard plan card for a new dashboard and
 * the change card, a diff of widgets. What they show is the kit's (`@strukt/ui-kit/plan`); the
 * card, its buttons and what happens after are Home's.
 */
import type { DashboardBuilt, DashboardChangePreview, DashboardPlanPreview } from '@strukt/shared/browser';
import { Button, Label } from '@strukt/ui-kit';
import { DashboardChangeBody, DashboardPlanBody, planStyles as styles } from '@strukt/ui-kit/plan';
import { clsx } from 'clsx';
import { ArrowRight, Check, CircleAlert } from 'lucide-react';
import { useState } from 'react';
import { valueText } from '../project/dashboards/ControlsBar';
import { useDashboardFiles } from '../project/dashboards/useDashboardFiles';
import { useUi } from '../store';
import { Decided } from './HomeCards';
import home from './Home.module.css';
import type { HomeAction } from './types';
import { useHome } from './useHome';

function useCardActions(action: HomeAction) {
  const act = useHome((s) => s.act);
  const [busy, setBusy] = useState(false);
  const run = async (path: 'home.confirm' | 'home.decline', after?: () => void) => {
    setBusy(true);
    await act(path, { actionId: action.id });
    setBusy(false);
    after?.();
  };
  return { busy, run };
}

/** Puts the cursor in the chat's message box, so you can say what to change. */
function focusComposer() {
  const box = document.querySelector<HTMLTextAreaElement>('textarea[aria-label^="Message"]');
  box?.focus();
}

function Built({ action, verb }: { action: HomeAction; verb: 'Built' | 'Changed' }) {
  const go = useUi((s) => s.go);
  const r = action.result as DashboardBuilt | null;
  if (action.status !== 'done' || !r) return <Decided action={action} />;
  return (
    <div className={styles.built}>
      <div className={home.receipt}>
        <span>
          <Check aria-hidden /> {verb} &quot;{r.title}&quot;
        </span>
        {r.space ? (
          <>
            <span>
              <Check aria-hidden /> Put in {r.space.title}, on {r.space.branch}, not committed yet
            </span>
            <span>
              <Check aria-hidden /> Commit it there, then open a draft PR. Its calls ask for your confirm once
              it’s merged.
            </span>
          </>
        ) : (
          <>
            <span>
              <Check aria-hidden />{' '}
              {r.projectId === null
                ? 'Saved on this Mac, in Home › Dashboards'
                : `Saved to .strukt/${r.path}`}
            </span>
            <span>
              <Check aria-hidden /> {r.approved.length} {r.approved.length === 1 ? 'call' : 'calls'} confirmed
            </span>
          </>
        )}
      </div>
      {r.waiting?.length ? (
        <span className={styles.lo}>
          <CircleAlert aria-hidden /> {r.waiting.length} {r.waiting.length === 1 ? 'call asks' : 'calls ask'}{' '}
          first. Open the dashboard and use Review the call to allow it.
        </span>
      ) : null}
      {r.refused.length ? (
        <span className={clsx(styles.lo, styles.bad)}>
          <CircleAlert aria-hidden /> Won&apos;t refresh: {r.refused.map((x) => x.reason).join(' ')}
        </span>
      ) : null}
      <div>
        {r.space ? (
          <Button size="sm" onClick={() => go({ space: r.space!.id })}>
            Open the space <ArrowRight size={14} aria-hidden />
          </Button>
        ) : null}
        <Button
          size="sm"
          variant={r.space ? 'ghost' : undefined}
          onClick={() => {
            if (r.projectId !== null) {
              useDashboardFiles.getState().openNext(r.projectId, r.dashboardId);
              go({ project: r.projectId, tab: 'dashboards' });
              return;
            }
            // An app dashboard (D18.9) opens in Home › Dashboards.
            useDashboardFiles.getState().openNext(null, r.dashboardId);
            useUi.getState().setHomeTab('dashboards');
            go({ view: 'home' });
          }}
        >
          Open dashboard <ArrowRight size={14} aria-hidden />
        </Button>
      </div>
    </div>
  );
}

/** The Dashboard plan card: widgets, their exact calls and refresh, drawn on sampled rows. */
export function DashboardPlanCard({ action }: { action: HomeAction }) {
  const preview = useHome((s) => s.preview);
  const { busy, run } = useCardActions(action);
  const p = action.found?.preview as DashboardPlanPreview | undefined;
  if (!p?.spec) return null;
  return (
    <div
      className={clsx(home.confirm, styles.card)}
      role="group"
      aria-label={`Dashboard plan: ${p.spec.title}`}
    >
      <Label className={home.blueLabel}>Dashboard plan</Label>
      <DashboardPlanBody preview={p} />
      {action.status === 'pending' ? (
        <div className={home.acts}>
          <Button
            variant="primary"
            size="sm"
            loading={busy}
            disabled={preview}
            onClick={() => void run('home.confirm')}
          >
            Build it
          </Button>
          <Button
            size="sm"
            disabled={busy || preview}
            onClick={() => void run('home.decline', focusComposer)}
          >
            Change the plan
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || preview}
            onClick={() => void run('home.decline')}
          >
            Not now
          </Button>
        </div>
      ) : (
        <Built action={action} verb="Built" />
      )}
    </div>
  );
}

/** The change card: the widgets a change adds, removes and changes, before and after. */
export function DashboardChangeCard({ action }: { action: HomeAction }) {
  const preview = useHome((s) => s.preview);
  const { busy, run } = useCardActions(action);
  const p = action.found?.preview as DashboardChangePreview | undefined;
  if (!p?.diff) return null;
  return (
    <div className={clsx(home.confirm, styles.card)} role="group" aria-label={`Change to ${p.before.title}`}>
      <Label className={home.blueLabel}>Change to {p.before.title}</Label>
      <DashboardChangeBody preview={p} valueText={valueText} />
      {action.status === 'pending' ? (
        <div className={home.acts}>
          <Button
            variant="primary"
            size="sm"
            loading={busy}
            disabled={preview}
            onClick={() => void run('home.confirm')}
          >
            Apply
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || preview}
            onClick={() => void run('home.decline')}
          >
            Discard
          </Button>
        </div>
      ) : (
        <Built action={action} verb="Changed" />
      )}
    </div>
  );
}
