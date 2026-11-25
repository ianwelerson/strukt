import { Button, Dialog } from '@strukt/ui-kit';
import { useState } from 'react';
import { useWorkspace } from '../data/workspace';
import styles from './Shell.module.css';

/**
 * Welcome back: Strukt stopped while spaces were working, so they were paused. You can resume every
 * one, or leave them paused and resume each yourself.
 */
export function WelcomeBack() {
  const pending = useWorkspace((s) => s.welcomeBack);
  const projects = useWorkspace((s) => s.projects);
  const [busy, setBusy] = useState(false);
  if (!pending) return null;
  const answer = (go: boolean) => {
    setBusy(true);
    void useWorkspace
      .getState()
      .answerWelcomeBack(go)
      .catch(() => {})
      .finally(() => setBusy(false));
  };
  const n = pending.spaces.length;
  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : answer(false))}
      title="Welcome back"
      description={`Strukt stopped unexpectedly while ${n} space${n === 1 ? ' was' : 's were'} working, so ${n === 1 ? 'it was' : 'they were'} paused. Nothing was lost.`}
      footer={
        <>
          <Button disabled={busy} onClick={() => answer(false)}>
            Keep paused
          </Button>
          <Button variant="primary" loading={busy} onClick={() => answer(true)}>
            Continue {n === 1 ? 'it' : `all ${n}`}
          </Button>
        </>
      }
    >
      <ul className={styles.wbList}>
        {pending.spaces.map((s) => (
          <li key={s.id}>
            <b>{s.title}</b>
            <small>{projects.find((p) => p.id === s.projectId)?.name ?? ''}</small>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
