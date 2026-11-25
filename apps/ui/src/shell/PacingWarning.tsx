import { Button, IconButton } from '@strukt/ui-kit';
import { MemoryStick, X } from 'lucide-react';
import { useState } from 'react';
import { pacingOn, useGovernor } from '../data/governor';
import styles from './Shell.module.css';

/**
 * Above every view while Pace work by memory is off and memory is critical or worse (ADR 0038).
 * It only informs: Strukt acts on nothing. Its one action turns pacing back on. Dismissed, it
 * stays away until memory recovers and runs low again.
 */
export function PacingWarning() {
  const status = useGovernor((s) => s.status);
  const setPacing = useGovernor((s) => s.setPacing);
  const low = status.memory.level === 'critical' || status.memory.level === 'emergency';
  const shown = !pacingOn(status) && low;
  const [dismissed, setDismissed] = useState(false);
  const [busy, setBusy] = useState(false);
  // Memory recovered: the next time it runs low, the note shows again.
  if (!low && dismissed) setDismissed(false);
  if (!shown || dismissed) return null;
  return (
    <div className={styles.pacingWarn} role="alert">
      <MemoryStick size={16} aria-hidden="true" />
      <span className={styles.pacingWarnText}>
        Memory is low. Strukt isn&apos;t pacing work, so things may slow down.
      </span>
      <Button
        size="sm"
        loading={busy}
        onClick={async () => {
          setBusy(true);
          await setPacing(true);
          setBusy(false);
        }}
      >
        Turn pacing back on
      </Button>
      <IconButton label="Dismiss" icon={<X size={14} />} onClick={() => setDismissed(true)} />
    </div>
  );
}
