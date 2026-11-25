import { Button, Spinner } from '@strukt/ui-kit';
import { useEffect, useState } from 'react';
import { useWorkspace } from '../data/workspace';
import styles from './EngineDown.module.css';

/**
 * What the app shows when it can't reach the engine: never sample data. While it starts (or
 * comes back after a restart), a short wait. When nothing answers, what went wrong, where the log
 * is, and Retry. The window keeps watching, so it fills in by itself once the engine answers.
 */
export function EngineDown() {
  const engine = useWorkspace((s) => s.engine);
  const retry = useWorkspace((s) => s.retryEngine);
  const [problem, setProblem] = useState<{ error: string | null; log: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const offline = engine === 'offline';

  useEffect(() => {
    if (!offline) return;
    let live = true;
    void window.strukt
      ?.engineProblem?.()
      .then((p) => live && setProblem(p))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [offline]);

  return (
    <div className={styles.screen} data-testid="app">
      <div className={styles.drag} aria-hidden="true" />
      <main className={styles.body} aria-live="polite">
        {offline ? (
          <>
            <h1 className={styles.title}>Engine not running</h1>
            <p className={styles.text}>
              Strukt can&apos;t reach its engine, so there is nothing to show yet. This window fills in by
              itself once the engine answers.
            </p>
            {problem?.error ? <p className={styles.error}>{problem.error}</p> : null}
            {problem?.log ? (
              <p className={styles.text}>
                Its log: <code className={styles.path}>{problem.log}</code>
              </p>
            ) : null}
            <Button
              variant="primary"
              loading={busy}
              onClick={async () => {
                setBusy(true);
                await retry().finally(() => setBusy(false));
              }}
            >
              Retry
            </Button>
          </>
        ) : (
          <p className={styles.waiting}>
            <Spinner />
            Starting the engine…
          </p>
        )}
      </main>
    </div>
  );
}
