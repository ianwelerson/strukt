import { clsx } from 'clsx';
import type { ReactNode } from 'react';
import { useWorkspace } from '../data/workspace';
import { openInEditor } from '../editor/EditorFrames';
import { useUi } from '../store';
import { ago } from '../work/types';
import s from './CodeReview.module.css';
import type { Finding, Report, ReviewDetail, Tone } from './types';
import { useCodeReview } from './useCodeReview';

export const TONE: Record<Tone, string> = { ok: s.ok!, warn: s.warn!, bad: s.bad!, none: s.none! };
export const SEVERITY = { high: 'High', med: 'Medium', low: 'Low' } as const;
export const SEVERITY_ORDER: Finding['severity'][] = ['high', 'med', 'low'];

export const Pill = ({ tone, children }: { tone: Tone; children: ReactNode }) => (
  <span className={clsx(s.verd, TONE[tone])}>{children}</span>
);

export const Sev = ({ severity }: { severity: Finding['severity'] }) => (
  <span className={clsx(s.sev, s[severity])}>{SEVERITY[severity]}</span>
);

export const Size = ({ add, del }: { add: number | null; del: number | null }) =>
  add === null && del === null ? null : (
    <span>
      <span className={s.add}>+{add ?? 0}</span> <span className={s.del}>−{del ?? 0}</span>
    </span>
  );

export const checksClass = (c: string) =>
  c === 'passing' ? s.checksOk : c === 'failing' ? s.checksBad : c === 'pending' ? s.checksWait : undefined;
export const checksText = (c: string) => (c === 'none' ? 'no checks' : `checks ${c}`);
export const mbOf = (bytes: number | null) =>
  bytes === null ? null : `${Math.max(1, Math.round(bytes / 1048576))} MB`;
export const base = (p: string) => p.split('/').pop() ?? p;
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const shortSha = (sha: string | null | undefined) => (sha ? sha.slice(0, 7) : '');

/** Who reviewed, with which model and when: one fact each, for a `Meta` row. */
export function modelFacts(r: Report): string[] {
  const who = r.provider === 'claude' ? 'Claude' : (r.provider ?? 'AI');
  return [who, r.model, r.endedAt ? ago(r.endedAt) : null].filter((x): x is string => Boolean(x));
}

/** Grey blocks where content is loading, sized like what comes. Static, so motion stays calm. */
export function Skeleton({ rows = 3, label }: { rows?: number; label: string }) {
  return (
    <div className={s.skel} role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <span key={i} className={s.skelLine} style={{ width: `${[92, 74, 58, 83, 66][i % 5]}%` }} />
      ))}
    </div>
  );
}

/** One empty state: what is missing, and one thing to do about it. */
export function EmptyState({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className={s.emptyBox}>
      <b>{title}</b>
      {children ? <p>{children}</p> : null}
      {action ? <div className={s.emptyActs}>{action}</div> : null}
    </div>
  );
}

/** A space on this PR's branch, whose editor can open its files. */
export function useSpaceOnBranch(detail: ReviewDetail): string | null {
  return useWorkspace(
    (w) =>
      w.spaces.find(
        (x) =>
          x.branch === detail.head &&
          (!detail.projectId || x.projectId === detail.projectId) &&
          Boolean(x.engine?.worktreePath),
      )?.id ?? null,
  );
}

/**
 * Opens a file at a line: in the editor of a space on the PR's branch when there is one,
 * otherwise in the Files tab, scrolled to the line.
 */
export function useOpenLine(detail: ReviewDetail): {
  open: (path: string, line?: number) => void;
  inEditor: boolean;
} {
  const spaceId = useSpaceOnBranch(detail);
  const setFile = useCodeReview((x) => x.setFile);
  const setTab = useCodeReview((x) => x.setTab);
  return {
    inEditor: spaceId !== null,
    open: (path, line) => {
      if (spaceId) {
        void useWorkspace.getState().setMode(spaceId, 'editor');
        useUi.getState().go({ space: spaceId });
        openInEditor(spaceId, path, line);
        return;
      }
      setFile(path, line ?? null);
      setTab('files');
    },
  };
}

/** A file and line as a link that opens it (see useOpenLine). */
export function LineLink({
  detail,
  path,
  line,
  short = false,
}: {
  detail: ReviewDetail;
  path: string;
  line?: number | undefined;
  short?: boolean;
}) {
  const { open, inEditor } = useOpenLine(detail);
  const where = `${short ? base(path) : path}${line ? `:${line}` : ''}`;
  return (
    <button
      type="button"
      className={s.loc}
      title={inEditor ? `Open ${path} in the editor` : `Show ${path} in Files`}
      onClick={() => open(path, line)}
    >
      {where}
    </button>
  );
}
