import { useEffect, useState } from 'react';
import type { RepoInspection } from '../data/workspace';

/** A clone or starter the engine runs in the background (`projects.job`). */
export interface JobView {
  id: string;
  kind: 'clone' | 'starter';
  title: string;
  state: 'running' | 'done' | 'failed' | 'stuck' | 'stopped';
  lines: string[];
  error: string | null;
  /** The command to finish it by hand, in `cwd`. */
  manual: { cwd: string; command: string } | null;
  inspection: RepoInspection | null;
  /** The repo was already in your code folder and opens as it is. */
  existing: boolean;
}

export const errorText = (e: unknown) =>
  e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e);

export const tilde = (path: string) => path.replace(/^\/Users\/[^/]+/, '~');

/** Follows a job until it ends. `onDone` runs once, when it finished well. */
export function useJob(
  started: JobView | null,
  onDone: (job: JobView) => void,
  everyMs = 400,
): { job: JobView | null; error: string | null } {
  // What was read last, for the job it was read for; a new job starts from what was handed in.
  const [seen, setSeen] = useState<{ id: string; job: JobView | null; error: string | null } | null>(null);
  useEffect(() => {
    if (!started) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const next = (j: JobView) => {
      if (j.state === 'running') timer = setTimeout(() => void poll(), everyMs);
      else if (j.state === 'done') onDone(j);
    };
    const poll = async () => {
      try {
        const j = await window.strukt!.query<JobView>('projects.job', { jobId: started.id });
        if (!live) return;
        setSeen({ id: started.id, job: j, error: null });
        next(j);
      } catch (e) {
        if (live)
          setSeen((s) => ({ id: started.id, job: s?.id === started.id ? s.job : null, error: errorText(e) }));
      }
    };
    next(started);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // The job's id decides what is followed; onDone is read when it ends.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [started?.id]);
  const mine = started && seen?.id === started.id ? seen : null;
  const job = started ? (mine?.job ?? started) : null;
  const error = mine?.error ?? null;
  return { job, error };
}
