/**
 * Workflow and PR pieces from the mock: PhaseProgress (the phase bars, the phase name and "1 of 6"),
 * WorkflowSteps (a workflow's steps in order, when each runs and what must pass),
 * GateList, GatePills (gates passed on a message), CheckChips (a PR's checks), NextBox,
 * FindingRow (F1…) and CommentRow.
 */
import { clsx } from 'clsx';
import { Check, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { Meta } from './Meta';
import styles from './Workflow.module.css';

export type PhaseState = 'done' | 'current' | 'hold' | 'todo' | 'skipped';

export interface PhaseProgressProps {
  phases: { name: string; status: PhaseState }[];
  /** The bars only (tiles, board rows), or with the current phase's name (the AI panel). */
  variant?: 'bars' | 'stepper';
  /** Shown instead of the current phase's name (Hand-off once finished). */
  label?: string;
}

export function PhaseProgress({ phases, variant = 'bars', label }: PhaseProgressProps) {
  const visible = phases.filter((p) => p.status !== 'skipped');
  const at = visible.findIndex((p) => p.status === 'current' || p.status === 'hold');
  const finished = at < 0 && visible.every((p) => p.status === 'done');
  const bars = (
    <div className={clsx(styles.phases, variant === 'stepper' && styles.lg)} aria-hidden="true">
      {visible.map((p) => (
        <i key={p.name} className={clsx(styles[p.status === 'todo' ? 'todo' : p.status])} title={p.name} />
      ))}
    </div>
  );
  if (variant === 'bars') return bars;
  const index = finished ? visible.length - 1 : Math.max(at, 0);
  const name = label ?? visible[index]?.name ?? '';
  return (
    <div
      className={styles.stepper}
      role="group"
      aria-label={`Phase ${index + 1} of ${visible.length}: ${name}`}
    >
      {bars}
      <Meta className={styles.stepLabel}>
        <b>{name}</b>
        {`${index + 1} of ${visible.length}`}
      </Meta>
    </div>
  );
}

/** One tick of a small phase track: finished, waiting on you, running, in review or not yet. */
export type TickState = 'done' | 'now' | 'run' | 'review' | 'fail' | 'todo';

/**
 * The small phase track: five short ticks, no labels, on sidebar rows, cards and lists. Progress
 * reads as a shape: green for finished steps, yellow where it waits on you, blue once in review,
 * red for a step that failed (the PR's checks).
 */
export function PhaseTicks({
  steps,
  label,
  className,
}: {
  steps: TickState[];
  label?: string;
  className?: string;
}) {
  return (
    <span
      className={clsx(styles.ticks, className)}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {steps.map((t, i) => (
        <i key={i} className={t === 'todo' ? undefined : styles[`t-${t}`]} />
      ))}
    </span>
  );
}

export interface WorkflowStep {
  id: string;
  name: string;
  /** When it starts ("When the space starts", "After Plan"). */
  when: ReactNode;
  /** What it does, in one line. */
  what?: ReactNode;
  /** Gates that must pass before the next step, by label. */
  gates?: string[];
  /** A tag after the name ("Your instructions"). */
  tag?: ReactNode;
  /** Draws the step as having a problem (the editor's preview). */
  invalid?: boolean;
}

/**
 * A workflow's steps, in order, joined by a line: each one's name, when it starts, what it does
 * and the gates that must pass before the next. `empty` shows when there are no steps.
 */
export function WorkflowSteps({
  steps,
  label,
  empty,
}: {
  steps: WorkflowStep[];
  label?: string;
  empty?: ReactNode;
}) {
  if (!steps.length) return empty ? <div className={styles.wsEmpty}>{empty}</div> : null;
  return (
    <ol className={styles.ws} aria-label={label}>
      {steps.map((s, i) => (
        <li key={s.id} className={clsx(styles.wsStep, s.invalid && styles.wsBad)}>
          <span className={styles.wsNum} aria-hidden="true">
            {i + 1}
          </span>
          <div className={styles.wsBody}>
            <div className={styles.wsHead}>
              <b>{s.name || 'Untitled step'}</b>
              {s.tag ? <span className={styles.wsTag}>{s.tag}</span> : null}
            </div>
            <span className={styles.wsWhen}>{s.when}</span>
            {s.what ? <span className={styles.wsWhat}>{s.what}</span> : null}
            {s.gates?.length ? (
              <span className={styles.wsGates}>
                <span className={styles.wsGatesLabel}>Must pass</span>
                {s.gates.map((g) => (
                  <span key={g} className={styles.wsGate}>
                    {g}
                  </span>
                ))}
              </span>
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  );
}

export type GateTone = 'ok' | 'run' | 'wait' | 'bad' | 'no';
const MARK: Record<GateTone, string> = { ok: '✓', run: '●', wait: '●', bad: '✕', no: '○' };

export interface GateRow {
  id: string;
  label: ReactNode;
  tone: GateTone;
  reason?: ReactNode;
}

/** A list of phases or gates with their state (the mock's .gl). */
export function GateList({ rows, label }: { rows: GateRow[]; label?: string }) {
  return (
    <ul className={styles.gl} aria-label={label}>
      {rows.map((r) => (
        <li key={r.id} className={styles[r.tone]}>
          <span className={styles.mark} aria-hidden="true">
            {MARK[r.tone]}
          </span>
          <span className={styles.text}>
            {r.label}
            {r.reason ? <span className={styles.reason}>{r.reason}</span> : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Gates that passed, as green pills on a message ("Code review", "Local CI"). */
export function GatePills({ gates }: { gates: string[] }) {
  return (
    <div className={styles.pills}>
      {gates.map((g) => (
        <span key={g} className={styles.pill}>
          <Check aria-hidden="true" />
          {g}
        </span>
      ))}
    </div>
  );
}

export interface CheckChip {
  name: string;
  state: 'passing' | 'pending' | 'failing';
}

/** A PR's checks (the mock's .chk2). */
export function CheckChips({ checks }: { checks: CheckChip[] }) {
  return (
    <div className={styles.chips}>
      {checks.map((c) => (
        <span
          key={c.name}
          className={clsx(
            styles.chip,
            c.state === 'passing' ? styles.chipOk : c.state === 'failing' ? styles.chipBad : styles.chipRun,
          )}
        >
          {c.state === 'passing' ? (
            <Check aria-hidden="true" />
          ) : c.state === 'failing' ? (
            <X aria-hidden="true" />
          ) : null}
          {c.name}
          <span className={styles.srOnly}>{c.state === 'pending' ? ' running' : ` ${c.state}`}</span>
        </span>
      ))}
    </div>
  );
}

/** What happens next, in one sentence, with the actions that fit. */
export function NextBox({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <div className={styles.next} role="status">
      <span className={styles.nextLabel}>Next</span>
      <div>{children}</div>
      {actions ? <div className={styles.nextActions}>{actions}</div> : null}
    </div>
  );
}

export interface FindingRowProps {
  id: string;
  title: string;
  location?: string;
  detail?: string;
  severity: 'high' | 'med' | 'low';
  actions?: ReactNode;
}

const SEVERITY = { high: 'High', med: 'Medium', low: 'Low' } as const;

/** One review finding (F1…) with where it is and what to do. */
export function FindingRow({ id, title, location, detail, severity, actions }: FindingRowProps) {
  return (
    <div className={styles.finding}>
      <span className={styles.fid}>{id}</span>
      <div>
        <b>{title}</b>
        {location ? <code className={styles.loc}>{location}</code> : null}
        {detail ? <small>{detail}</small> : null}
        {actions ? <div className={styles.factions}>{actions}</div> : null}
      </div>
      <span
        className={clsx(
          styles.sev,
          severity === 'high' ? styles.sevHigh : severity === 'low' ? styles.sevLow : styles.sevMed,
        )}
      >
        {SEVERITY[severity]}
      </span>
    </div>
  );
}

/** One PR comment: who, where, what. */
export function CommentRow({
  author,
  where,
  onOpen,
  children,
}: {
  author: string;
  where?: string;
  /** Opens the file at the comment's line; `where` becomes the link. */
  onOpen?: () => void;
  children: ReactNode;
}) {
  return (
    <div className={styles.comment}>
      <b>{author}</b>
      {where && onOpen ? (
        <button
          type="button"
          className={styles.commentWhere}
          title={`Open ${where} in the editor`}
          onClick={onOpen}
        >
          <code>{where}</code>
        </button>
      ) : where ? (
        <code>{where}</code>
      ) : null}
      <div>{children}</div>
    </div>
  );
}

export interface ProofCell {
  /** Before, Design or After. */
  label: string;
  /** The image (a data URL in the app); left out while it loads or when there is none. */
  src?: string;
  /** Under the image: "2.4% different", "Not taken". */
  note?: ReactNode;
  tone?: 'ok' | 'bad';
}

export interface ProofSize {
  /** "390×844", maybe with the page ("/pricing at 390×844"). */
  size: string;
  cells: ProofCell[];
}

/**
 * Proofs and screenshots: one table per screen size with Before, Design and After side by side,
 * as in the PR's proofs section.
 */
export function ProofGallery({ sizes, label }: { sizes: ProofSize[]; label?: string }) {
  return (
    <div className={styles.proofs} role="group" aria-label={label}>
      {sizes.map((s) => (
        <figure key={s.size} className={styles.proofSize}>
          <figcaption className={styles.proofCaption}>{s.size}</figcaption>
          <div className={styles.proofRow} style={{ gridTemplateColumns: `repeat(${s.cells.length}, 1fr)` }}>
            {s.cells.map((c) => (
              <div key={c.label} className={styles.proofCell}>
                <span className={styles.proofLabel}>{c.label}</span>
                {c.src ? (
                  <img className={styles.proofImg} src={c.src} alt={`${c.label} at ${s.size}`} />
                ) : (
                  <span className={styles.proofEmpty} aria-label={`${c.label} at ${s.size}: not taken`} />
                )}
                {c.note ? (
                  <span
                    className={clsx(
                      styles.proofNote,
                      c.tone === 'bad' ? styles.proofBad : c.tone === 'ok' ? styles.proofOk : undefined,
                    )}
                  >
                    {c.note}
                  </span>
                ) : null}
              </div>
            ))}
          </div>
        </figure>
      ))}
    </div>
  );
}
