import * as RadixPopover from '@radix-ui/react-popover';
import { clsx } from 'clsx';
import type { CSSProperties, ReactNode } from 'react';
import type { Tone } from './Controls';
import styles from './Gauges.module.css';

const toneColor = (tone: Tone) => `var(--${tone === 'muted' ? 'fg-lo' : tone})`;

export interface MeterProps {
  /** 0 to 1. */
  value: number;
  tone?: Tone;
  /** Marks along the track, 0 to 1 (memory levels: start 45%, tight 30%, …). */
  ticks?: readonly number[];
  /** `sm` is the status bar's mini meter. */
  size?: 'md' | 'sm';
  label: string;
  className?: string;
}

/** A thin bar with optional level marks, like the memory meter in Activity and the status bar. */
export function Meter({ value, tone = 'green', ticks = [], size = 'md', label, className }: MeterProps) {
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100);
  return (
    <span
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      className={clsx(styles.meter, size === 'sm' && styles.sm, className)}
    >
      <b style={{ width: `${pct}%`, background: toneColor(tone) }} />
      {ticks.map((t) => (
        <u key={t} style={{ left: `${Math.round(t * 100)}%` }} aria-hidden="true" />
      ))}
    </span>
  );
}

export interface SlotPipsProps {
  capacity: number;
  used: number;
  /** Slots memory allows right now, after the used ones (shown faintly). */
  room?: number;
  /** `bar` stretches across a card; `dots` are the small fixed pips of the Slots control. */
  variant?: 'bar' | 'dots';
  label: string;
}

/** Work slots: one pip per slot, filled when in use. */
export function SlotPips({ capacity, used, room = 0, variant = 'bar', label }: SlotPipsProps) {
  return (
    <span className={clsx(styles.pips, variant === 'dots' && styles.dots)} role="img" aria-label={label}>
      {Array.from({ length: Math.max(0, capacity) }, (_, i) => (
        <i key={i} data-state={i < used ? 'on' : i < used + room ? 'room' : undefined} />
      ))}
    </span>
  );
}

export interface PopoverProps {
  trigger: ReactNode;
  children: ReactNode;
  align?: 'start' | 'center' | 'end';
  /** Width in px. */
  width?: number;
  label: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

/** A card that opens from a button, for small controls like Run at once. */
export function Popover({
  trigger,
  children,
  align = 'end',
  width = 380,
  label,
  open,
  onOpenChange,
}: PopoverProps) {
  return (
    <RadixPopover.Root {...(open !== undefined ? { open } : {})} onOpenChange={onOpenChange}>
      <RadixPopover.Trigger asChild>{trigger}</RadixPopover.Trigger>
      <RadixPopover.Portal>
        <RadixPopover.Content
          className={styles.popover}
          style={{ width } as CSSProperties}
          align={align}
          sideOffset={6}
          aria-label={label}
        >
          {children}
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
}
