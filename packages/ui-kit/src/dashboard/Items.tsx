import {
  safeLink,
  type DashboardRow,
  type ListProps,
  type StatusProps,
  type TableProps,
} from '@strukt/shared/browser';
import { clsx } from 'clsx';
import type { CSSProperties } from 'react';
import { field, formatAge, formatValue, num, statusTone, toTime } from './format';
import { ItemLink, OpenIcon, StatusPill } from './parts';
import styles from './Dashboard.module.css';

/** Sorts and limits rows as a widget's props say (the engine's transforms ran before this). */
function shown(rows: readonly DashboardRow[], limit: number, sort?: { field: string; dir: 'asc' | 'desc' }) {
  const out = [...rows];
  if (sort) {
    const key = (r: DashboardRow) => {
      const v = field(r, sort.field);
      return num(v) ?? toTime(v) ?? String(v ?? '');
    };
    out.sort((a, b) => {
      const x = key(a);
      const y = key(b);
      const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
      return sort.dir === 'asc' ? c : -c;
    });
  }
  return out.slice(0, limit);
}

export function TableWidget({ props, rows }: { props: TableProps; rows: readonly DashboardRow[] }) {
  const cols = props.columns;
  const style = { '--cols': cols.length - 1 } as CSSProperties;
  return (
    <div className={styles.table} role="table" aria-label={props.label}>
      <div className={styles.tw}>
        <div className={clsx(styles.tr, styles.th)} style={style} role="row">
          {cols.map((c, i) => (
            <span
              key={c.field + i}
              role="columnheader"
              className={i && c.format !== 'text' && !c.status ? styles.num : undefined}
            >
              {c.label}
            </span>
          ))}
          <span />
        </div>
        {shown(rows, props.limit, props.sort).map((row, r) => {
          const href = field(row, props.link);
          return (
            <ItemLink key={r} href={href} tip="Open this item" className={styles.tr} style={style}>
              {cols.map((c, i) => {
                const v = field(row, c.field);
                return (
                  <span
                    key={c.field + i}
                    role="cell"
                    className={clsx(
                      i === 0 && styles.first,
                      i && c.format !== 'text' && !c.status && styles.num,
                    )}
                  >
                    {c.status ? (
                      <StatusPill tone={statusTone(v, props.statusMap)} value={v} />
                    ) : (
                      formatValue(v, c.format, props.currency)
                    )}
                  </span>
                );
              })}
              <OpenIcon shown={safeLink(href) !== null} />
            </ItemLink>
          );
        })}
      </div>
    </div>
  );
}

export function ListWidget({
  props,
  rows,
  now,
}: {
  props: ListProps;
  rows: readonly DashboardRow[];
  now: number;
}) {
  return (
    <div className={styles.list} role="list" aria-label={props.label}>
      {rows.slice(0, props.limit).map((row, i) => {
        const href = field(row, props.link);
        const state = props.status ? field(row, props.status) : undefined;
        return (
          <div role="listitem" key={i} className={styles.row}>
            <ItemLink href={href} tip="Open this item" className={styles.li}>
              <span className={styles.lt}>
                <span className={styles.t1}>{formatValue(field(row, props.title), 'text')}</span>
                {props.meta ? <small>{formatValue(field(row, props.meta), 'text')}</small> : null}
              </span>
              {props.status ? <StatusPill tone={statusTone(state, props.statusMap)} value={state} /> : null}
              {props.time ? (
                <span className={styles.age}>{formatAge(toTime(field(row, props.time)), now)}</span>
              ) : null}
              <OpenIcon shown={safeLink(href) !== null} />
            </ItemLink>
          </div>
        );
      })}
    </div>
  );
}

export function StatusWidget({ props, rows }: { props: StatusProps; rows: readonly DashboardRow[] }) {
  return (
    <div className={styles.status} role="list" aria-label={props.label}>
      {rows.slice(0, props.limit).map((row, i) => {
        const href = field(row, props.link);
        const state = field(row, props.state);
        return (
          <div role="listitem" key={i} className={styles.row}>
            <ItemLink href={href} tip="Open this item" className={styles.si}>
              <span className={styles.sl}>{formatValue(field(row, props.name), 'text')}</span>
              <StatusPill tone={statusTone(state, props.statusMap)} value={state} />
              <span className={styles.sv}>
                {props.value ? formatValue(field(row, props.value), props.valueFormat) : ''}
              </span>
              <OpenIcon shown={safeLink(href) !== null} />
            </ItemLink>
          </div>
        );
      })}
    </div>
  );
}
