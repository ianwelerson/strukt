import * as RadixDialog from '@radix-ui/react-dialog';
import { clsx } from 'clsx';
import { Check, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button, IconButton } from './Button';
import styles from './Wizard.module.css';

export interface WizardStep<T extends string = string> {
  id: T;
  label: string;
}

export interface WizardProps<T extends string> {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  /** A plain picture beside the title, never a control. */
  icon?: ReactNode;
  /** The name of the close control at the top right (Escape does the same). */
  closeLabel?: string;
  steps: readonly WizardStep<T>[];
  step: T;
  /** Jump to a step you already passed. Later steps can't be skipped to. */
  onStep: (step: T) => void;
  /** A line at the bottom of the step list. */
  note?: ReactNode;
  /** A step is working: the step list is locked so nobody leaves it halfway. */
  busy?: boolean;
  /** The step's title and description, kept in place while the step scrolls. */
  heading?: ReactNode;
  /** The buttons along the bottom, usually a `WizardFooter`: Back on the left, Continue on the right. */
  footer: ReactNode;
  children: ReactNode;
}

/** A modal with numbered steps on the left and the current step on the right. */
export function Wizard<T extends string>({
  open,
  onOpenChange,
  title,
  icon,
  closeLabel = 'Close',
  steps,
  step,
  onStep,
  note,
  busy,
  heading,
  footer,
  children,
}: WizardProps<T>) {
  const current = steps.findIndex((s) => s.id === step);
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className={styles.overlay} />
        <RadixDialog.Content
          className={styles.wizard}
          aria-describedby={undefined}
          // A click outside never closes a wizard halfway; its own buttons (and Escape) do.
          onInteractOutside={(e) => e.preventDefault()}
          // Focus starts on the wizard itself, not on the first step in the list, so no step
          // looks picked; Tab still reaches the steps and the buttons.
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (e.currentTarget as HTMLElement | null)?.focus();
          }}
        >
          <div className={styles.side}>
            <RadixDialog.Title className={styles.title}>
              {icon ? (
                <span className={styles.icon} aria-hidden="true">
                  {icon}
                </span>
              ) : null}
              {title}
            </RadixDialog.Title>
            <ol className={styles.steps} aria-label="Steps">
              {steps.map((s, i) => (
                <li key={s.id} className={clsx(i === current && styles.on, i < current && styles.done)}>
                  <button
                    type="button"
                    disabled={i > current || (busy === true && i !== current)}
                    aria-current={i === current ? 'step' : undefined}
                    onClick={() => onStep(s.id)}
                  >
                    <span className={styles.n} aria-hidden="true">
                      {i < current ? <Check size={12} /> : i + 1}
                    </span>
                    {s.label}
                  </button>
                </li>
              ))}
            </ol>
            {note ? <p className={styles.note}>{note}</p> : null}
          </div>
          <div className={styles.main}>
            <IconButton
              className={styles.close}
              label={closeLabel}
              icon={<X size={16} />}
              disabled={busy}
              onClick={() => onOpenChange(false)}
            />
            {heading ? <div className={styles.head}>{heading}</div> : <div />}
            <div className={styles.body}>{children}</div>
            <div className={styles.foot}>{footer}</div>
          </div>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

export interface WizardFooterProps {
  /** Goes to the step before. Left out on the first step, so there is no Back. */
  onBack?: () => void;
  backDisabled?: boolean;
  /** A short line between Back and Continue, such as progress or what went wrong. */
  status?: ReactNode;
  /** Continue: always does what the step says, then moves on. */
  next: { label: string; onClick: () => void; disabled?: boolean; loading?: boolean };
}

/** A wizard's bottom row: Back on the left, Continue on the right. Close sits at the top. */
export function WizardFooter({ onBack, backDisabled, status, next }: WizardFooterProps) {
  return (
    <>
      {onBack ? (
        <Button variant="ghost" disabled={backDisabled} onClick={onBack}>
          Back
        </Button>
      ) : null}
      <span className={styles.status}>{status}</span>
      <Button variant="primary" disabled={next.disabled} loading={next.loading} onClick={next.onClick}>
        {next.label}
      </Button>
    </>
  );
}
