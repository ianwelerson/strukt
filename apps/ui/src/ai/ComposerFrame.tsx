/**
 * The one message box every chat uses: a space's, Home's, a project's, the dashboard builder's,
 * Code Review's and the read-only Ask boxes. The box, the chips of what goes with the message,
 * and a bar that always reads the same way: the provider, model and effort menu first, then the
 * surface's own chips, a short note, the context ring, and Send or Stop. Each chat passes only
 * what is its own.
 *
 * The bar is always one row. As the box narrows, the provider's name, the note and the ring's
 * word drop first (container queries), then the picker hides when the rest would not fit beside
 * it (measured, so it follows the box and not the window).
 */
import { IconButton, Tooltip } from '@strukt/ui-kit';
import { clsx } from 'clsx';
import { ArrowRight, Square, X } from 'lucide-react';
import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEventHandler,
  type ReactNode,
  type Ref,
  type RefObject,
} from 'react';
import styles from './Ai.module.css';
import { ModelPicker, type ModelPickerProps } from './ModelPicker';

/** Something that goes with the message, shown as a chip inside the box until it is sent. */
export interface ComposerChip {
  key: string;
  icon: ReactNode;
  label: string;
  onRemove: () => void;
}

export interface ComposerFrameProps {
  /** Above the box: suggestions, notices, messages waiting, errors. */
  above?: ReactNode;
  chips?: ComposerChip[];
  value: string;
  onChange: (value: string) => void;
  onKeyDown?: KeyboardEventHandler<HTMLTextAreaElement>;
  /** The box's accessible name ("Message Home"). */
  label: string;
  placeholder: string;
  disabled?: boolean;
  boxRef?: Ref<HTMLTextAreaElement>;
  /** The provider, model and effort menu; it always comes first in the bar. */
  picker?: ModelPickerProps | null;
  /** The surface's own chips (attach, commands, ＠ Space, Project, Source…). */
  tools?: ReactNode;
  /** A short note after the chips ("Actions ask before they run"). */
  note?: ReactNode;
  /** How full the session's context is; left out where the chat doesn't report it. */
  context?: { percent: number; used?: number; window?: number } | null;
  /** Answering now: Stop shows instead of Send. */
  busy: boolean;
  /** Shown before Stop while busy ("Send when done"). */
  busyExtra?: ReactNode;
  canSend: boolean;
  onSend: () => void;
  onStop: () => void;
  /** A narrow panel: the ring drops its label and the picker the provider's name. */
  compact?: boolean;
  /** What Send says it does ("Ask" in a read-only chat). */
  sendLabel?: string;
}

/** Below this, the note is a sliver of letters: it hides instead. */
export const NOTE_MIN = 96;

/** What shows in the bar's row: the picker, and the note in the room left over. */
export interface BarFit {
  picker: boolean;
  note: boolean;
}

/**
 * What fits in the bar's row. `used` is the width everything but the picker and the note takes,
 * `picker` the picker's own width. The note only takes what is left, so it never pushes anything
 * out. Pure, so the answer is the same whether things show or hide: no flicker.
 */
export function barFit(available: number, used: number, picker: number, gap: number): BarFit {
  const withPicker = picker > 0 && used + gap + picker <= available;
  const left = available - used - gap - (withPicker ? picker + gap : 0);
  return { picker: withPicker, note: left >= NOTE_MIN };
}

/**
 * Measures a bar, or null when it isn't laid out (a hidden tab, a test). A hidden picker or note
 * stays laid out out of the row, so the widths are current.
 */
function measureFit(el: HTMLElement): BarFit | null {
  const available = el.clientWidth;
  if (!available) return null;
  const gap = parseFloat(getComputedStyle(el).columnGap) || 0;
  let used = 0;
  let parts = 0;
  let picker = 0;
  for (const child of Array.from(el.children) as HTMLElement[]) {
    const part = child.dataset.part;
    if (part === 'picker') {
      picker = child.getBoundingClientRect().width;
      continue;
    }
    if (part === 'note') continue;
    const own = getComputedStyle(child);
    if (own.display === 'none') continue;
    used += child.getBoundingClientRect().width + (parseFloat(own.marginRight) || 0);
    parts++;
  }
  used += gap * Math.max(0, parts - 1);
  return barFit(available, used, picker, gap);
}

const ALL: BarFit = { picker: true, note: true };

/** What fits in the bar's row, measured on the bar itself (not the window). */
function useBarFit(bar: RefObject<HTMLDivElement | null>): BarFit {
  const [fit, setFit] = useState<BarFit>(ALL);
  useLayoutEffect(() => {
    const el = bar.current;
    if (!el) return;
    const check = () => {
      const next = measureFit(el);
      if (next) setFit((was) => (was.picker === next.picker && was.note === next.note ? was : next));
    };
    check();
    // The box resizing, and chips coming and going (Send when done, Stop, a label changing).
    const resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(check);
    resized?.observe(el);
    const changed = new MutationObserver(check);
    changed.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      resized?.disconnect();
      changed.disconnect();
    };
  }, [bar]);
  return fit;
}

export function ComposerFrame({
  above,
  chips = [],
  value,
  onChange,
  onKeyDown,
  label,
  placeholder,
  disabled,
  boxRef,
  picker,
  tools,
  note,
  context,
  busy,
  busyExtra,
  canSend,
  onSend,
  onStop,
  compact = false,
  sendLabel = 'Send',
}: ComposerFrameProps) {
  const barRef = useRef<HTMLDivElement>(null);
  const fit = useBarFit(barRef);
  const pickerShown = fit.picker;
  const hot = (context?.percent ?? 0) >= 70;
  const ring = context ? (
    <span
      className={styles.ctx}
      aria-label={`Context ${context.percent}% full`}
      title={`Context ${context.percent}% full`}
    >
      <span
        className={styles.ring}
        style={{ '--p': context.percent, '--ring': hot ? 'var(--yellow)' : 'var(--green)' } as CSSProperties}
        aria-hidden
      />
      {context.percent}%{compact ? null : <span className={styles.ctxWord}> context</span>}
    </span>
  ) : (
    <span className={styles.ctxGap} />
  );
  return (
    <div className={styles.composer} data-composer>
      <div className={styles.composerIn}>
        {above}
        <div className={styles.box}>
          {chips.length ? (
            <div className={styles.attached} aria-label="Goes with the message">
              {chips.map((c) => (
                <span key={c.key} className={styles.attachedChip}>
                  {c.icon}
                  <span>{c.label}</span>
                  <IconButton label={`Remove ${c.label}`} icon={<X size={12} />} onClick={c.onRemove} />
                </span>
              ))}
            </div>
          ) : null}
          <textarea
            ref={boxRef}
            aria-label={label}
            value={value}
            disabled={disabled}
            placeholder={placeholder}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={onKeyDown}
          />
          <div
            ref={barRef}
            className={styles.bar}
            data-testid="composer-bar"
            data-picker={picker ? (pickerShown ? 'shown' : 'hidden') : undefined}
          >
            {picker ? (
              <ModelPicker
                {...picker}
                {...(compact ? { compact } : {})}
                {...(pickerShown ? {} : { hidden: true })}
              />
            ) : null}
            {tools ? <span className={styles.barTools}>{tools}</span> : null}
            {note ? (
              <span className={clsx(styles.barNote, !fit.note && styles.barNoteHidden)} data-part="note">
                {note}
              </span>
            ) : null}
            {context && context.used !== undefined && context.window !== undefined ? (
              <Tooltip
                content={`${context.used.toLocaleString()} of ${context.window.toLocaleString()} tokens`}
              >
                {ring}
              </Tooltip>
            ) : (
              ring
            )}
            {busy ? (
              <>
                {busyExtra}
                <IconButton
                  label="Stop"
                  icon={<Square size={14} />}
                  className={clsx(styles.send, styles.stop)}
                  onClick={onStop}
                />
              </>
            ) : (
              <IconButton
                label={sendLabel}
                shortcut="↩"
                icon={<ArrowRight size={16} />}
                className={styles.send}
                onClick={onSend}
                disabled={!canSend || disabled}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
