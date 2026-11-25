import {
  Button,
  RequirementList,
  EvidenceGallery,
  type RequirementTone,
  type EvidenceCell,
} from '@strukt/ui-kit';
import { Eye, Square } from 'lucide-react';
import { useUi } from '../store';
import styles from './Review.module.css';
import type { VerificationView, VerifyRun, VerifyShot } from './types';
import { useShots } from './usePr';

const TONE: Record<VerifyRun['status'], RequirementTone> = {
  waiting: 'run',
  running: 'run',
  passed: 'ok',
  failed: 'bad',
  error: 'wait',
  stopped: 'no',
};

function Gallery({ view, keys }: { view: VerificationView; keys: { page: string; size: string }[] }) {
  const find = (run: VerifyRun | null, role: VerifyShot['role'], k: { page: string; size: string }) =>
    run?.shots.find((s) => s.role === role && s.page === k.page && s.size === k.size);
  const withDesign = view.references.some((r) => r.role === 'source' || r.role === 'target');
  const rows = keys.map((k) => ({
    k,
    before: find(view.preview, 'before', k),
    design: find(view.visual, 'design', k),
    after: find(view.preview, 'after', k),
  }));
  const wanted = rows.flatMap((r) => [
    ...(r.before && view.preview ? [{ runId: view.preview.id, shot: r.before.index }] : []),
    ...(r.design && view.visual ? [{ runId: view.visual.id, shot: r.design.index }] : []),
    ...(r.after && view.preview ? [{ runId: view.preview.id, shot: r.after.index }] : []),
  ]);
  const srcs = useShots(wanted);
  const cell = (label: string, run: VerifyRun | null, shot: VerifyShot | undefined): EvidenceCell => {
    const c: EvidenceCell = { label };
    const src = run && shot ? srcs[`${run.id}:${shot.index}`] : undefined;
    if (src) c.src = src;
    if (typeof shot?.diffPercent === 'number') {
      c.note = `${shot.diffPercent}% different`;
      c.tone = shot.diffPercent * 1 > view.tolerance ? 'bad' : 'ok';
    } else if (!shot) c.note = 'Not taken';
    return c;
  };
  const sizes = rows.map((r) => ({
    size: r.k.page === '/' ? r.k.size : `${r.k.page} at ${r.k.size}`,
    cells: [
      ...(r.before ? [cell('Before', view.preview, r.before)] : []),
      ...(withDesign ? [cell('Design', view.visual, r.design)] : []),
      cell('After', view.preview, r.after),
    ],
  }));
  return <EvidenceGallery label="Screenshots" sizes={sizes} />;
}

/**
 * The preview check and the visual match (D14), after the Pull request section: what was seen of
 * the preview, the screenshots per size (Before, Design, After) and requests that were faked.
 */
export function VerificationSection({
  spaceId,
  view,
  busy,
  act,
}: {
  spaceId: string;
  view: VerificationView;
  busy: string | null;
  act: (key: string, path: 'verify.run' | 'verify.stop', input: unknown) => void;
}) {
  const openDialog = useUi((s) => s.openDialog);
  const rows = [];
  if (view.preview)
    rows.push({
      id: 'p',
      tone: TONE[view.preview.status],
      label: 'Preview check',
      reason: view.preview.reason,
    });
  if (view.visual)
    rows.push({ id: 'v', tone: TONE[view.visual.status], label: 'Visual match', reason: view.visual.reason });
  const keys = [
    ...new Map(
      (view.preview?.shots ?? [])
        .filter((s) => s.role === 'after')
        .map((s) => [`${s.page} ${s.size}`, { page: s.page, size: s.size }]),
    ).values(),
  ];
  const faked = [...new Set((view.preview?.faked ?? []).map((f) => `${f.method} ${f.url}`))];
  return (
    <>
      {!view.source ? (
        <p className={styles.mut}>No preview is set up. Add a preview URL template to the environment.</p>
      ) : view.ui === false ? (
        <p className={styles.mut}>Not a UI change, so there is nothing to screenshot.</p>
      ) : !rows.length ? (
        <p className={styles.mut}>
          Checked at {view.sizes.join(', ')} once the commit is pushed and its preview is up.
        </p>
      ) : (
        <RequirementList rows={rows} label="Preview checks" />
      )}
      {keys.length ? <Gallery view={view} keys={keys} /> : null}
      {faked.length ? (
        <p className={styles.mut}>Faked so no real data was created: {faked.join(', ')}.</p>
      ) : null}
      <div className={styles.row}>
        {!view.browser.installed ? (
          <Button size="sm" onClick={() => openDialog({ kind: 'installBrowser' })}>
            Install the checks browser
          </Button>
        ) : view.running ? (
          <Button
            size="sm"
            icon={<Square size={12} />}
            loading={busy === 'vstop'}
            onClick={() => act('vstop', 'verify.stop', { spaceId })}
          >
            Stop
          </Button>
        ) : null}
        {view.preview?.status === 'passed' && view.evidence?.status !== 'passed' && !view.running ? (
          <Button size="sm" variant="primary" onClick={() => openDialog({ kind: 'uploadEvidence', spaceId })}>
            Upload evidence
          </Button>
        ) : null}
        {view.browser.installed && !view.running && view.sha && view.source ? (
          <Button
            size="sm"
            icon={<Eye size={14} />}
            loading={busy === 'vrun'}
            onClick={() => act('vrun', 'verify.run', { spaceId })}
          >
            Check the preview
          </Button>
        ) : null}
      </div>
    </>
  );
}
