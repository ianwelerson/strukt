import * as RadixTooltip from '@radix-ui/react-tooltip';
import { Info } from 'lucide-react';
import type { ReactElement, ReactNode } from 'react';
import styles from './Tooltip.module.css';

export const TooltipProvider = ({ children }: { children: ReactNode }) => (
  <RadixTooltip.Provider delayDuration={450} skipDelayDuration={200}>
    {children}
  </RadixTooltip.Provider>
);

export interface TooltipProps {
  content: ReactNode;
  shortcut?: string;
  side?: 'top' | 'right' | 'bottom' | 'left';
  children: ReactElement;
}

/** A tooltip that never clips. Works without a provider (one is created on demand). */
export function Tooltip({ content, shortcut, side = 'bottom', children }: TooltipProps) {
  return (
    <RadixTooltip.Provider delayDuration={450}>
      <RadixTooltip.Root>
        <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
        <RadixTooltip.Portal>
          <RadixTooltip.Content className={styles.tip} side={side} sideOffset={6}>
            {content}
            {shortcut ? <span className={styles.key}>{shortcut}</span> : null}
          </RadixTooltip.Content>
        </RadixTooltip.Portal>
      </RadixTooltip.Root>
    </RadixTooltip.Provider>
  );
}

export interface InfoTipProps {
  /** What it explains, in a sentence or two. */
  content: ReactNode;
  /** The button's accessible name: "About Where". */
  label: string;
  side?: TooltipProps['side'];
}

/**
 * A small info mark beside a label: hover or focus it to read what the label means. It sits on
 * the label's center line.
 */
export function InfoTip({ content, label, side = 'top' }: InfoTipProps) {
  return (
    <Tooltip content={content} side={side}>
      <button type="button" className={styles.info} aria-label={label}>
        <Info size={14} aria-hidden="true" />
      </button>
    </Tooltip>
  );
}
