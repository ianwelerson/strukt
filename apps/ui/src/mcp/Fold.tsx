/**
 * Fields a server can take but doesn't need, folded under one line until you open it ("Optional
 * headers (2)"). Open by itself when one of them has something to fix.
 */
import { ChevronRight } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import f from './mcp.module.css';

export function Fold({
  label,
  defaultOpen = false,
  children,
}: {
  label: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <div className={f.fold}>
      <button
        type="button"
        className={f.foldHead}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        <ChevronRight size={14} aria-hidden="true" />
        {label}
      </button>
      {open ? (
        <div id={id} className={f.foldBody}>
          {children}
        </div>
      ) : null}
    </div>
  );
}
