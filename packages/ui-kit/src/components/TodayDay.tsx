/**
 * Today's day page (ADR 0076), shared by the Mac app's Home and the plugin's Today tab: the welcome,
 * setup cards, the meeting, today's calendar and First up. These parts only draw: each product
 * reads its own data and passes the actions.
 */
import { clsx } from 'clsx';
import type { ReactNode } from 'react';
import s from './TodayDay.module.css';

/** The page: one column when its own width is under 1100 px. */
export function TodayPage({ children }: { children: ReactNode }) {
  return <div className={s.page}>{children}</div>;
}

export interface WelcomeNote {
  key: string;
  icon: ReactNode;
  tone?: 'accent' | 'warn';
  content: ReactNode;
  action?: ReactNode;
}

export function TodayWelcome({
  date,
  greeting,
  summary,
  notes = [],
  actions,
}: {
  date: string;
  greeting: string;
  summary: string;
  notes?: readonly WelcomeNote[];
  actions?: ReactNode;
}) {
  return (
    <section className={s.welcome} aria-label="Welcome">
      <div className={s.hello}>
        <span className={s.date}>{date}</span>
        <h1 className={s.greet}>{greeting}</h1>
        <p className={s.sum}>{summary}</p>
        {notes.length ? (
          <ul className={s.notes}>
            {notes.map((n) => (
              <li key={n.key}>
                <span
                  className={clsx(s.ni, n.tone === 'accent' && s.acc, n.tone === 'warn' && s.warn)}
                  aria-hidden="true"
                >
                  {n.icon}
                </span>
                <span>{n.content}</span>
                {n.action}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {actions ? (
        <div className={s.acts} role="group" aria-label="Your day">
          {actions}
        </div>
      ) : null}
    </section>
  );
}

export function FocusPill({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  return (
    <span className={s.focusPill}>
      {icon}
      {children}
    </span>
  );
}

/** A card across the page: End the day's offer, or a setup step with Hide. */
export function TodayCard({
  kind = 'setup',
  icon,
  title,
  body,
  note,
  actions,
  label,
}: {
  kind?: 'offer' | 'setup' | 'warn';
  icon: ReactNode;
  title: string;
  body: ReactNode;
  note?: ReactNode;
  actions: ReactNode;
  label?: string;
}) {
  return (
    <section
      className={clsx(kind === 'offer' ? s.offer : s.setup, kind === 'warn' && s.setupWarn)}
      aria-label={label ?? title}
    >
      <span className={kind === 'offer' ? s.offerIcon : s.setupIcon} aria-hidden="true">
        {icon}
      </span>
      <div className={s.cardText}>
        <h2>{title}</h2>
        <p>{body}</p>
        {note ? <p className={s.lo}>{note}</p> : null}
      </div>
      <div className={s.cardActs}>{actions}</div>
    </section>
  );
}

export function TodayCards({ children }: { children: ReactNode }) {
  return <div className={s.setups}>{children}</div>;
}

/** Two columns, 7 to 5. Narrow, the meeting and First up come first, then the calendar. */
export function TodayGrid({ left, right }: { left: ReactNode; right: ReactNode }) {
  return (
    <div className={s.grid}>
      <div className={s.col}>{left}</div>
      <div className={s.col}>{right}</div>
    </div>
  );
}

/** Class names for panels in the grid, so the narrow order holds. */
export const todayPanel = {
  meeting: s.meetingPanel,
  firstUp: s.firstPanel,
  calendar: s.calPanel,
  later: s.later,
  now: s.isNow,
} as const;

/** A column of panels that come after the day's own (Queued, Mentions). */
export function TodayLater({ children }: { children: ReactNode }) {
  return <div className={clsx(s.col, s.later)}>{children}</div>;
}

export function NowPill({ children = 'Now' }: { children?: ReactNode }) {
  return <span className={s.nowPill}>{children}</span>;
}

export interface MeetingChip {
  key: string;
  kind: string;
  label: string;
  onOpen: () => void;
}

/** The meeting panel's body: what, when, what it's about and its buttons. */
export function MeetingBody({
  icon,
  title,
  when,
  chips = [],
  actions,
}: {
  icon: ReactNode;
  title: string;
  when: string;
  chips?: readonly MeetingChip[];
  actions?: ReactNode;
}) {
  return (
    <div className={s.meetBody}>
      <span className={s.meetIcon} aria-hidden="true">
        {icon}
      </span>
      <div className={s.meetText}>
        <span className={s.meetTitle}>{title}</span>
        <span className={s.lo}>{when}</span>
        {chips.length ? (
          <div className={s.chips}>
            {chips.map((c) => (
              <button key={c.key} type="button" className={s.chip} onClick={c.onOpen}>
                <span className={s.chipKind}>{c.kind}</span>
                {c.label}
              </button>
            ))}
          </div>
        ) : null}
      </div>
      {actions ? <div className={s.meetActs}>{actions}</div> : null}
    </div>
  );
}

/** The standup update in the meeting card: three short sections and its buttons. */
export function MeetingUpdate({
  icon,
  since,
  sections,
  actions,
}: {
  icon: ReactNode;
  since: string;
  sections: readonly [string, string][];
  actions: ReactNode;
}) {
  return (
    <div className={s.update}>
      <div className={s.updateHead}>
        <span className={clsx(s.ni, s.acc)} aria-hidden="true">
          {icon}
        </span>
        <div className={s.meetText}>
          <b>Your update</b>
          <span className={s.meta}>{since}</span>
        </div>
        {actions}
      </div>
      <dl className={s.updateBody}>
        {sections.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export interface AgendaRow {
  key: string;
  time: string;
  kind: 'meet' | 'block' | 'free' | 'agent';
  title: string;
  meta?: string;
  state?: 'past' | 'on';
  /** Pills and buttons at the row's end. */
  end?: ReactNode;
}

/** Today's calendar as a list: meetings, blocked time, free gaps and agent starts. */
export function TodayAgenda({ rows, agentIcon }: { rows: readonly AgendaRow[]; agentIcon?: ReactNode }) {
  return (
    <ol className={s.agenda}>
      {rows.map((r) => (
        <li
          key={r.key}
          className={clsx(
            s.ev,
            r.kind === 'meet'
              ? s.kMeet
              : r.kind === 'block'
                ? s.kBlock
                : r.kind === 'agent'
                  ? s.kAgent
                  : s.kFree,
            r.state === 'on' && s.on,
            r.state === 'past' && s.past,
          )}
        >
          <span className={s.time}>{r.time}</span>
          <span className={s.mark} aria-hidden="true">
            <i />
          </span>
          <div className={s.evBody}>
            <div className={s.evLine}>
              <span className={s.title}>{r.title}</span>
              {r.kind === 'agent' ? (
                <span className={s.agentTag}>
                  {agentIcon}
                  Agent
                </span>
              ) : null}
            </div>
            {r.meta ? <span className={s.meta}>{r.meta}</span> : null}
          </div>
          <div className={s.evEnd}>{r.end}</div>
        </li>
      ))}
    </ol>
  );
}

export function TodayNotice({
  icon,
  children,
  action,
}: {
  icon: ReactNode;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className={s.stale}>
      <span className={clsx(s.ni, s.warn)} aria-hidden="true">
        {icon}
      </span>
      <span className={s.cardText}>{children}</span>
      {action}
    </div>
  );
}

export function TodayEmpty({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className={s.empty}>
      {icon}
      <span>{children}</span>
    </div>
  );
}

export function CalendarFoot({
  icon,
  children,
  action,
}: {
  icon: ReactNode;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className={s.calFoot}>
      {icon}
      <span className={s.grow}>{children}</span>
      {action}
    </div>
  );
}

export type NeedKind = 'answer' | 'review' | 'fix' | 'start' | 'read';

/** One row of First up: what it needs, what it is and where it came from. */
export function FirstUpRow({
  needs,
  label,
  waiting,
  title,
  meta,
  actions,
}: {
  needs: NeedKind;
  label: string;
  /** An agent waits on you: the row stands out. */
  waiting?: boolean;
  title: string;
  meta: string;
  actions?: ReactNode;
}) {
  return (
    <div className={clsx(s.row, waiting && s.wait)}>
      <span
        className={clsx(
          s.need,
          needs === 'answer' && s.needAnswer,
          needs === 'review' && s.needReview,
          needs === 'fix' && s.needFix,
        )}
      >
        {label}
      </span>
      <div className={s.rowText}>
        <span className={s.title}>{title}</span>
        <span className={s.meta}>{meta}</span>
      </div>
      {actions ? <span className={s.rowActs}>{actions}</span> : null}
    </div>
  );
}

export function TodayRows({ children }: { children: ReactNode }) {
  return <div className={s.rows}>{children}</div>;
}

/** The divider before the rest of the page. */
export function EverythingElse() {
  return (
    <div className={s.else} role="separator" aria-label="Everything else">
      <span>Everything else</span>
      <i />
    </div>
  );
}
