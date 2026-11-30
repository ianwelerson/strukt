/**
 * The standup draft (ADR 0076), as it will be copied. The day page's parts are in TodayDay.
 */
import { Button } from './Button';
import styles from './Today.module.css';

/** The standup as it will be copied. */
export function StandupDraft({ text, onCopy }: { text: string; onCopy?: () => void }) {
  return (
    <div className={styles.card}>
      <pre className={styles.draft} aria-label="Standup">
        {text}
      </pre>
      {onCopy ? (
        <div className={styles.cardHead}>
          <span className={styles.when}>Nothing posts. Copy it where your team keeps standups.</span>
          <span className={styles.grow} />
          <Button size="sm" variant="primary" onClick={onCopy}>
            Copy
          </Button>
        </div>
      ) : null}
    </div>
  );
}
