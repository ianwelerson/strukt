import { clsx } from 'clsx';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import styles from './Cards.module.css';
import { Label } from './Controls';

export interface InboxCardProps {
  /** `question` and `approval` are yellow (they need you), `confirm` is blue. */
  tone?: 'question' | 'confirm';
  /** Answered or closed: the tint goes quiet. */
  done?: boolean;
  /** The small uppercase line ("Question", "Needs you"). */
  label: ReactNode;
  title: ReactNode;
  children?: ReactNode;
  className?: string;
}

/** A card from the Inbox, shown in timelines and lists (the mock's .qcard / .confirm). */
export const InboxCard = ({ tone = 'question', done, label, title, children, className }: InboxCardProps) => (
  <section
    className={clsx(styles.card, tone === 'confirm' && styles.confirm, done && styles.done, className)}
    aria-label={typeof title === 'string' ? title : undefined}
  >
    <Label className={styles.label}>{label}</Label>
    <h3>{title}</h3>
    {children}
  </section>
);

/** What would run, in mono (a command, a file). */
export const CardDetail = ({ children }: { children: ReactNode }) => (
  <pre className={styles.detail}>{children}</pre>
);

export const CardActions = ({ children }: { children: ReactNode }) => (
  <div className={styles.actions}>{children}</div>
);

export interface OptionButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  /** Shown before the label: 1, 2, 3. */
  num: number;
  label: ReactNode;
  description?: ReactNode;
  recommended?: boolean;
  /** The answer that was given (stays readable when the card is answered). */
  chosen?: boolean;
}

/** One answer on a question card (the mock's .opt). */
export const OptionButton = ({
  num,
  label,
  description,
  recommended,
  chosen,
  className,
  ...rest
}: OptionButtonProps) => (
  <button
    type="button"
    className={clsx(styles.opt, chosen && styles.chosen, className)}
    aria-pressed={chosen === undefined ? undefined : chosen}
    {...rest}
  >
    <span className={styles.num} aria-hidden="true">
      {num}
    </span>
    <span>
      <b>
        {recommended ? (
          <>
            <span className={styles.star} aria-hidden="true">
              ★
            </span>{' '}
          </>
        ) : null}
        {label}
        {recommended ? <span className={styles.hidden}> (recommended)</span> : null}
      </b>
      {description ? <small>{description}</small> : null}
    </span>
  </button>
);
