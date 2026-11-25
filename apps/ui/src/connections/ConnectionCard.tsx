/**
 * The one card for every connection: a built-in provider, a Claude account, an MCP server, an
 * API source or an experimental integration. Always the same parts in the same places:
 *
 * - the head: logo, name (with an Official badge), what it is, and its status pill on the right,
 *   the logo and the pill on the name's top line;
 * - what needs doing now, when something does (a fix, a sign-in waiting);
 * - a few facts as label and value rows;
 * - one row that opens the rest in a dialog ("What it gives you", sign-in forms, what it can't
 *   do yet), so a card never grows;
 * - one row of actions at the bottom, so actions line up across cards, and the More menu at the
 *   head's right end, after the status pill.
 *
 * Settings › Connections and the MCP tab use it. Nothing here knows a connection kind.
 */
import { Button, Dialog, Label, Menu, type MenuItem } from '@strukt/ui-kit';
import { clsx } from 'clsx';
import { ChevronRight, Ellipsis } from 'lucide-react';
import type { ReactNode } from 'react';
import c from './ConnectionCard.module.css';

export interface ConnectionRow {
  label: string;
  value: ReactNode;
  /** `error` for a failure, `warn` for something to do. */
  tone?: 'error' | 'warn';
  /** Code-like values (a command, an address) in the mono font. */
  mono?: boolean;
}

export interface ConnectionCardProps {
  /** Its name: the title and the card's accessible name. */
  name: string;
  logo: ReactNode;
  /** Beside the name, like the Official badge. */
  badge?: ReactNode;
  /** What it is, under the name. */
  subtitle?: ReactNode;
  /** The status pill on the right. */
  status?: ReactNode;
  /** What needs doing now, under the head. */
  fix?: ReactNode;
  rows?: readonly (ConnectionRow | null | false | undefined)[];
  /** The row that opens the rest in a dialog. */
  details?: { label: string; summary?: ReactNode; onOpen: () => void } | null;
  /** Buttons at the bottom, left to right. */
  actions?: ReactNode;
  /** The More menu, after the status pill. */
  menu?: MenuItem[];
  /** Messages under the actions: a result or an error. */
  messages?: ReactNode;
  /** Dialogs the card opens. */
  children?: ReactNode;
  className?: string;
}

export function ConnectionCard({
  name,
  logo,
  badge,
  subtitle,
  status,
  fix,
  rows = [],
  details,
  actions,
  menu,
  messages,
  children,
  className,
}: ConnectionCardProps) {
  const shown = rows.filter((r): r is ConnectionRow => Boolean(r));
  return (
    <section className={clsx(c.card, className)} aria-label={name}>
      <div className={c.head}>
        <span className={c.logo}>{logo}</span>
        <div className={c.title}>
          <span className={c.name}>
            <b>{name}</b>
            {badge}
          </span>
          {subtitle ? <small>{subtitle}</small> : null}
        </div>
        {status || menu?.length ? (
          <span className={c.status}>
            {status}
            {menu?.length ? (
              <Menu
                align="end"
                trigger={
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Ellipsis size={14} />}
                    aria-label={`More for ${name}`}
                  />
                }
                items={menu}
              />
            ) : null}
          </span>
        ) : null}
      </div>
      {fix ? <div className={c.fix}>{fix}</div> : null}
      {shown.length ? (
        <dl className={c.kv}>
          {shown.map((r) => (
            <div key={r.label} className={c.kvRow}>
              <dt>{r.label}</dt>
              <dd
                className={clsx(
                  r.mono && c.mono,
                  r.tone === 'error' && c.toneErr,
                  r.tone === 'warn' && c.toneWarn,
                )}
              >
                {r.value}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {details ? (
        <button type="button" className={c.details} onClick={details.onOpen} aria-haspopup="dialog">
          <Label>{details.label}</Label>
          {details.summary ? <small>{details.summary}</small> : null}
          <ChevronRight size={14} className={c.chev} aria-hidden="true" />
        </button>
      ) : null}
      {actions ? <div className={c.acts}>{actions}</div> : null}
      {messages}
      {children}
    </section>
  );
}

/** The dialog a card's details row opens: its name, what it is, the rest, and its actions. */
export function ConnectionDetails({
  name,
  subtitle,
  onClose,
  children,
  actions,
}: {
  name: string;
  subtitle?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  /** Buttons on the left of the footer, before Close. */
  actions?: ReactNode;
}) {
  return (
    <Dialog
      open
      width={600}
      closeLabel="Close"
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={name}
      description={subtitle}
      footer={
        <>
          {actions}
          <span className={c.grow} />
        </>
      }
    >
      <div className={c.body}>{children}</div>
    </Dialog>
  );
}

/** A status pill in the card's head: green when it works, yellow when it needs you. */
export function StatusPill({ tone, children }: { tone: 'ok' | 'warn' | 'bad' | 'off'; children: ReactNode }) {
  return <span className={clsx(c.pill, c[tone])}>{children}</span>;
}
