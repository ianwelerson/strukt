// The Strukt mark and a panel's header: the mark, the panel's name, a quiet line under it, and
// its actions on the right. Every Strukt panel in Orca starts with it.
import type { ReactNode } from 'react';

/** Strukt's mark, from packages/brand/mark.svg. */
export function Mark({ size = 18 }: { size?: number }) {
  return (
    <svg className="sk-mark" width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <path
        d="M23 7H12L8 11V12L12 16H20L24 20V21L20 25H9"
        stroke="var(--sk-mark, #F0B43C)"
        strokeWidth="3.4"
        strokeLinejoin="round"
      />
      <circle cx="23.6" cy="7" r="3.6" fill="var(--sk-mark, #F0B43C)" />
      <circle cx="8.4" cy="25" r="3.6" fill="var(--sk-mark, #F0B43C)" />
    </svg>
  );
}

export function Head({ title, sub, right }: { title: string; sub?: ReactNode; right?: ReactNode }) {
  return (
    <header className="sk-head">
      <Mark />
      <div className="sk-head-text">
        <h1>{title}</h1>
        {sub ? <div className="sk-head-sub">{sub}</div> : null}
      </div>
      {right ? <div className="sk-head-right">{right}</div> : null}
    </header>
  );
}
