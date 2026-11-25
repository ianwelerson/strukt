import {
  Button,
  Count,
  IconButton,
  InfoTip,
  Label,
  Menu,
  SearchField,
  Skeleton,
  type MenuItem,
} from '@strukt/ui-kit';
import { Ellipsis, EyeOff, Sparkles, X } from 'lucide-react';
import type { ComponentProps, ReactNode, Ref } from 'react';
import c from './Catalog.module.css';

/**
 * The pieces of a catalog screen (Skills and MCP): the filter bar and body, a section with a
 * title and count, a card per item with its actions in one row, a suggestion's reason, the
 * installed column, the dismissed list and its notice, an empty box and loading cards. They
 * hold no data of their own.
 */

/** The row under the header: the filter tabs and the search. */
export const CatalogBar = ({ children }: { children: ReactNode }) => <div className={c.bar}>{children}</div>;

/** The search in the bar, sized like Work's. */
export const CatalogSearch = (props: ComponentProps<typeof SearchField>) => (
  <SearchField {...props} className={c.search} />
);

/** A count after a filter tab's label. Nothing while it isn't known. */
export const SegCount = ({ value }: { value: number | undefined }) =>
  value === undefined ? null : <span className={c.segn}>{value}</span>;

/** The scrolling body: results with a column beside them, or one wide column (`full`). */
export const CatalogBody = ({ full, children }: { full?: boolean; children: ReactNode }) => (
  <div className={full ? `${c.body} ${c.full}` : c.body}>{children}</div>
);

/** The wide column's sections, stacked. */
export const CatalogMain = ({ children }: { children: ReactNode }) => (
  <div className={c.main}>{children}</div>
);

/** What went wrong, in one line over the list. */
export const CatalogError = ({ children }: { children: ReactNode }) =>
  children ? (
    <p className={c.error} role="alert">
      {children}
    </p>
  ) : null;

/** A titled group of cards, like "Recommended for your projects" or one install scope. */
export function CatalogSection({
  title,
  count,
  sub,
  actions,
  label,
  info,
  children,
}: {
  title: ReactNode;
  /** An info mark after the title: where the section's items come from. */
  info?: string;
  count?: number;
  /** Meta on the right of the title, like where the scope's files live. */
  sub?: ReactNode;
  actions?: ReactNode;
  /** The region's accessible name, when the title isn't plain text. */
  label?: string;
  children: ReactNode;
}) {
  return (
    <section className={c.section} aria-label={label ?? (typeof title === 'string' ? title : undefined)}>
      <div className={c.secHead}>
        <h2>{title}</h2>
        {info ? (
          <InfoTip content={info} label={`About ${typeof title === 'string' ? title : 'this list'}`} />
        ) : null}
        {count !== undefined ? <Count value={count} soft size="sm" /> : null}
        {sub ? <span className={c.secSub}>{sub}</span> : null}
        {actions ? <span className={c.secActs}>{actions}</span> : null}
      </div>
      {children}
    </section>
  );
}

/** One item: its name and source on top with the actions in one row, then reason, text and meta. */
export function CatalogCard({
  name,
  logo,
  badge,
  source,
  status,
  actions,
  reason,
  meta,
  children,
}: {
  name: string;
  /** A logo before the name (a service's icon). */
  logo?: ReactNode;
  /** Right after the name, on its line: the Official badge. Never with the actions. */
  badge?: ReactNode;
  /** Where it comes from, after the name. */
  source?: ReactNode;
  /** A pill or two before the actions (Update available, Installed in harbor). */
  status?: ReactNode;
  actions?: ReactNode;
  /** Why it is suggested: a {@link ReasonLine}. */
  reason?: ReactNode;
  /** The small row at the bottom: installs, agents. */
  meta?: ReactNode;
  /** The description. */
  children?: ReactNode;
}) {
  return (
    <section className={c.card} aria-label={name}>
      <div className={c.head}>
        {logo ? <span className={c.logo}>{logo}</span> : null}
        <h3 className={c.title}>
          <span className={c.name} title={name}>
            {name}
          </span>
          {badge ? <span className={c.badge}>{badge}</span> : null}
          {source ? <small title={typeof source === 'string' ? source : undefined}>{source}</small> : null}
        </h3>
        {status || actions ? (
          <div className={c.acts}>
            {status}
            {actions}
          </div>
        ) : null}
      </div>
      {reason}
      {children ? <p className={c.desc}>{children}</p> : null}
      {meta ? <div className={c.meta}>{meta}</div> : null}
    </section>
  );
}

/** A secondary action's name that a narrow card hides, leaving its icon (give the button an aria-label). */
export const CardLabel = ({ children }: { children: ReactNode }) => (
  <span className={c.btnText}>{children}</span>
);

/** Why an item is suggested, and the file that says so. No buttons: actions live in the card's row. */
export function ReasonLine({ reason, from }: { reason: string; from?: string }) {
  return (
    <p className={c.reason}>
      <Sparkles aria-hidden="true" />
      <span className={c.reasonLead}>Recommended because</span>
      <span className={c.reasonText}>{reason}</span>
      {from ? (
        <span className={c.from} title="Read from this file on your Mac">
          {from}
        </span>
      ) : null}
    </p>
  );
}

/** The card's overflow menu: less common actions such as Not for this project or Remove. */
export function MoreMenu({ label, items }: { label: string; items: MenuItem[] }) {
  return (
    <Menu
      align="end"
      width={320}
      trigger={<Button size="sm" variant="ghost" icon={<Ellipsis size={14} />} aria-label={label} />}
      items={items}
    />
  );
}

/** Nothing here yet: one plain line and the next step. */
export function CatalogEmpty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className={c.empty}>
      <span>{children}</span>
      {action}
    </div>
  );
}

/** A one-line note over the list, like "react won't be suggested in harbor" with Undo. */
export function CatalogNotice({
  icon,
  children,
  actions,
}: {
  icon?: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className={c.notice} role="status">
      {icon}
      <span className={c.grow}>{children}</span>
      {actions}
    </div>
  );
}

/** Placeholder cards while a list loads, the size of a card. */
export const CatalogLoading = ({ label, cards = 3 }: { label: string; cards?: number }) => (
  <div className={c.list} role="status" aria-label={label}>
    {Array.from({ length: cards }, (_, i) => (
      <div key={i} className={c.card} aria-hidden="true">
        <Skeleton label={label} lines={3} last="45%" />
      </div>
    ))}
  </div>
);

/** Cards stacked with the list's gap, or in columns on a wide screen (`grid`). */
export const CatalogList = ({ children, grid }: { children: ReactNode; grid?: boolean }) => (
  <div className={grid ? c.grid : c.list}>{children}</div>
);

/**
 * The note after you set a suggestion aside, like "Sentry won't be suggested in web", with Undo
 * and Close.
 */
export function DismissNotice({
  children,
  onUndo,
  onClose,
}: {
  children: ReactNode;
  onUndo: () => void;
  onClose: () => void;
}) {
  return (
    <CatalogNotice
      icon={<EyeOff aria-hidden="true" />}
      actions={
        <>
          <Button size="sm" variant="ghost" onClick={onUndo}>
            Undo
          </Button>
          <IconButton label="Close" icon={<X size={14} />} onClick={onClose} />
        </>
      }
    >
      {children}
    </CatalogNotice>
  );
}

/** The "N dismissed" button on the suggestions' section. */
export const DismissedButton = ({ count, onClick }: { count: number; onClick: () => void }) =>
  count ? (
    <Button size="sm" variant="ghost" icon={<EyeOff />} onClick={onClick}>
      {count} dismissed
    </Button>
  ) : null;

/** A suggestion you set aside: what, why, the file that says so. */
export interface DismissedItem {
  key: string;
  name: string;
  reason: string;
  from?: string | undefined;
}

/**
 * Under the suggestions: the ones you set aside, with Recommend again, and Turn off when
 * suggestions can be switched off. Where they come from is the section title's info mark.
 */
export function DismissedFooter({
  ref,
  items,
  open,
  onOpenChange: setOpen,
  onRestore,
  onTurnOff,
}: {
  ref?: Ref<HTMLElement>;
  items: DismissedItem[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRestore: (key: string) => void;
  onTurnOff?: () => void;
}) {
  if (!items.length && !onTurnOff) return null;
  return (
    <section ref={ref} className={c.box} aria-label="Dismissed recommendations">
      <div className={c.foot}>
        <EyeOff aria-hidden="true" />
        <span className={c.grow}>
          {items.length ? 'Recommendations you set aside' : 'Recommendations are on'}
        </span>
        {items.length ? (
          <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? 'Hide dismissed' : `Show ${items.length} dismissed`}
          </Button>
        ) : null}
        {onTurnOff ? (
          <Button size="sm" variant="ghost" onClick={onTurnOff}>
            Turn off
          </Button>
        ) : null}
      </div>
      {open
        ? items.map((s) => (
            <div key={s.key} className={c.row}>
              <b>{s.name}</b>
              <span className={c.why}>{s.reason}</span>
              {s.from ? <span className={c.from}>{s.from}</span> : null}
              <span className={c.rowAct}>
                <Button size="sm" variant="ghost" onClick={() => onRestore(s.key)}>
                  Recommend again
                </Button>
              </span>
            </div>
          ))
        : null}
    </section>
  );
}

/** One line in the installed column: a name and a short note on the right. */
export interface SideRow {
  key: string;
  name: string;
  note: string;
  /** Colors the note: an update (blue), something to check (yellow), working (green). */
  tone?: string | undefined;
  title?: string | undefined;
}

/** One box in the installed column: a scope, what's in it, or a line when nothing is. */
export interface SideGroup {
  key: string;
  label: string;
  sub: string;
  rows: SideRow[];
  empty: string;
}

/** The column beside the results: each scope at a glance, with Manage. Null groups load. */
export function CatalogSide({
  title = 'Installed',
  groups,
  loadingLabel,
  onManage,
  onOpen,
}: {
  title?: string;
  groups: SideGroup[] | null;
  loadingLabel: string;
  onManage: () => void;
  /** A row opens what it lists (an MCP server's details). Without it, rows are plain text. */
  onOpen?: (key: string) => void;
}) {
  if (!groups)
    return (
      <div className={c.side}>
        <div className={c.sideH}>
          <Label>{title}</Label>
        </div>
        {[0, 1].map((i) => (
          <div key={i} className={c.box}>
            <Skeleton label={loadingLabel} lines={3} className={c.skelPad} />
          </div>
        ))}
      </div>
    );
  const total = groups.reduce((n, g) => n + g.rows.length, 0);
  return (
    <div className={c.side}>
      <div className={c.sideH}>
        <span className={c.sideT}>
          <Label>{title}</Label>
          <Count value={total} soft size="sm" />
        </span>
        <Button size="sm" variant="ghost" onClick={onManage}>
          Manage
        </Button>
      </div>
      {groups.map((g) => (
        <div key={g.key} className={c.box}>
          <div className={c.boxH}>
            <b>{g.label}</b>
            <span title={g.rows.length ? g.sub : undefined}>{g.rows.length ? g.sub : 'None yet'}</span>
          </div>
          {g.rows.length ? (
            g.rows.map((r) => {
              const inner = (
                <>
                  <b>{r.name}</b>
                  <small className={r.tone ? c[r.tone] : undefined} title={r.title}>
                    {r.note}
                  </small>
                </>
              );
              return onOpen ? (
                <button
                  key={r.key}
                  type="button"
                  className={`${c.row} ${c.rowBtn}`}
                  aria-label={`${r.name} details`}
                  onClick={() => onOpen(r.key)}
                >
                  {inner}
                </button>
              ) : (
                <div key={r.key} className={c.row}>
                  {inner}
                </div>
              );
            })
          ) : (
            <div className={`${c.row} ${c.none}`}>{g.empty}</div>
          )}
        </div>
      ))}
    </div>
  );
}
