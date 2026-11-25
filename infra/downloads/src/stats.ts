import type { D1Like } from './env.ts';

/** What the stats page groups by. Fixed names only: they go into SQL. */
export const DIMENSIONS = ['version', 'arch', 'country', 'day', 'referrer'] as const;
export type Dimension = (typeof DIMENSIONS)[number];

export interface Row {
  key: string;
  downloads: number;
  updates: number;
}

export interface Stats {
  since: string | null;
  totals: { downloads: number; updates: number };
  by: Record<Dimension, Row[]>;
}

/** Folds `(key, kind, n)` rows into one row per key with both counts. */
export function pivot(rows: { k: string; kind: string; n: number }[]): Row[] {
  const map = new Map<string, Row>();
  for (const r of rows) {
    const row = map.get(r.k) ?? { key: r.k, downloads: 0, updates: 0 };
    if (r.kind === 'download') row.downloads += Number(r.n);
    else if (r.kind === 'update') row.updates += Number(r.n);
    map.set(r.k, row);
  }
  return [...map.values()];
}

const total = (r: Row) => r.downloads + r.updates;

/** Reads the counts, all time or from `since` (YYYY-MM-DD). */
export async function readStats(db: D1Like, since: string | null): Promise<Stats> {
  const where = since ? 'WHERE day >= ?' : '';
  const query = async (dim: Dimension) => {
    const stmt = db.prepare(
      `SELECT ${dim} AS k, kind, SUM(count) AS n FROM counts ${where} GROUP BY k, kind`,
    );
    const { results } = await (since ? stmt.bind(since) : stmt).all<{ k: string; kind: string; n: number }>();
    return pivot(results);
  };
  const entries = await Promise.all(DIMENSIONS.map(async (d) => [d, await query(d)] as const));
  const by = Object.fromEntries(entries) as Record<Dimension, Row[]>;
  by.day.sort((a, b) => (a.key < b.key ? 1 : -1));
  by.version.sort((a, b) => total(b) - total(a) || (a.key < b.key ? 1 : -1));
  for (const d of ['arch', 'country', 'referrer'] as const) by[d].sort((a, b) => total(b) - total(a));
  const totals = by.arch.reduce(
    (t, r) => ({ downloads: t.downloads + r.downloads, updates: t.updates + r.updates }),
    { downloads: 0, updates: 0 },
  );
  return { since, totals, by };
}

/** `?days=30` as a start day; anything else is all time. */
export function sinceFrom(days: string | null, now: Date): string | null {
  const n = Number(days);
  if (!days || !Number.isInteger(n) || n < 1 || n > 3650) return null;
  return new Date(now.getTime() - (n - 1) * 86_400_000).toISOString().slice(0, 10);
}

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const fmt = (n: number) => n.toLocaleString('en-US');

const LABELS: Record<Dimension, string> = {
  version: 'Versions',
  arch: 'Mac types',
  country: 'Countries',
  day: 'Days',
  referrer: 'Where new downloads came from',
};
const keyName = (dim: Dimension, key: string) =>
  dim === 'arch'
    ? key === 'arm64'
      ? 'Apple silicon'
      : key === 'x64'
        ? 'Intel'
        : key
    : key || (dim === 'referrer' ? 'Direct or unknown' : dim === 'country' ? 'Unknown' : key);

function table(dim: Dimension, rows: Row[], limit = 50): string {
  if (!rows.length)
    return `<section><h2>${LABELS[dim]}</h2><p class="none">Nothing counted yet.</p></section>`;
  const max = Math.max(...rows.map(total), 1);
  const body = rows
    .slice(0, limit)
    .map((r) => {
      const d = (r.downloads / max) * 100;
      const u = (r.updates / max) * 100;
      return `<tr><th scope="row">${esc(keyName(dim, r.key))}</th><td class="num">${fmt(r.downloads)}</td><td class="num">${fmt(r.updates)}</td><td class="bar"><span class="d" style="width:${d.toFixed(2)}%"></span><span class="u" style="width:${u.toFixed(2)}%"></span></td></tr>`;
    })
    .join('');
  const more = rows.length > limit ? `<p class="none">${rows.length - limit} more not shown.</p>` : '';
  return `<section><h2>${LABELS[dim]}</h2><table><thead><tr><th></th><th class="num">New</th><th class="num">Updates</th><th></th></tr></thead><tbody>${body}</tbody></table>${more}</section>`;
}

/** The last 60 days as columns, oldest on the left. */
function dayChart(rows: Row[], now: Date): string {
  const byDay = new Map(rows.map((r) => [r.key, r]));
  const days = Array.from({ length: 60 }, (_, i) =>
    new Date(now.getTime() - (59 - i) * 86_400_000).toISOString().slice(0, 10),
  );
  const max = Math.max(...days.map((d) => (byDay.get(d) ? total(byDay.get(d)!) : 0)), 1);
  const cols = days
    .map((d) => {
      const r = byDay.get(d) ?? { key: d, downloads: 0, updates: 0 };
      return `<div class="col" title="${d}: ${fmt(r.downloads)} new, ${fmt(r.updates)} updates"><span class="u" style="height:${((r.updates / max) * 100).toFixed(2)}%"></span><span class="d" style="height:${((r.downloads / max) * 100).toFixed(2)}%"></span></div>`;
    })
    .join('');
  return `<section><h2>Last 60 days</h2><div class="cols">${cols}</div><div class="axis"><span>${days[0]}</span><span>${days[59]}</span></div></section>`;
}

export function statsPage(s: Stats, now: Date, email: string, days: string | null): string {
  const all = s.totals.downloads + s.totals.updates;
  const share = all ? Math.round((s.totals.updates / all) * 100) : 0;
  const picked = s.since ? days : '';
  const range = (label: string, d: string) =>
    `<a href="/stats${d ? `?days=${d}` : ''}"${picked === d ? ' aria-current="true"' : ''}>${label}</a>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Strukt downloads</title>
<style>
:root { --bg:#f7f7f8; --fg:#1d1f23; --lo:#5d636e; --line:#e2e4e8; --tile:#fff; --d:#2f6fdf; --u:#c98a1b; color-scheme: light; }
@media (prefers-color-scheme: dark) { :root { --bg:#16181c; --fg:#e6e8eb; --lo:#9aa1ac; --line:#2a2e35; --tile:#1d2026; --d:#6ea0ff; --u:#e6ad4a; color-scheme: dark; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 14px/1.45 system-ui, -apple-system, sans-serif; }
main { max-width: 980px; margin: 0 auto; padding: 24px 16px 48px; }
h1 { font-size: 20px; margin: 0 0 4px; } h2 { font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: var(--lo); margin: 0 0 10px; }
.meta { color: var(--lo); margin: 0 0 20px; display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }
.meta a { color: var(--lo); text-decoration: none; padding: 2px 8px; border-radius: 6px; border: 1px solid transparent; }
.meta a[aria-current] { color: var(--fg); border-color: var(--line); }
.tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 12px; margin-bottom: 16px; }
.tile, section { background: var(--tile); border: 1px solid var(--line); border-radius: 10px; padding: 14px 16px; }
.tile b { display: block; font-size: 24px; font-variant-numeric: tabular-nums; }
.tile span { color: var(--lo); font-size: 12.5px; }
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 12px; }
section { margin-bottom: 12px; overflow-x: auto; }
table { width: 100%; border-collapse: collapse; }
th, td { text-align: left; padding: 5px 6px; border-top: 1px solid var(--line); font-weight: 400; white-space: nowrap; }
thead th { border-top: 0; color: var(--lo); font-size: 12px; }
.num { text-align: right; font-variant-numeric: tabular-nums; }
.bar { width: 40%; min-width: 80px; } .bar span { display: inline-block; height: 8px; vertical-align: middle; }
.d { background: var(--d); } .u { background: var(--u); }
.cols { display: flex; align-items: flex-end; gap: 2px; height: 140px; }
.col { flex: 1; height: 100%; display: flex; flex-direction: column-reverse; min-width: 3px; }
.col span { display: block; width: 100%; }
.axis { display: flex; justify-content: space-between; color: var(--lo); font-size: 12px; margin-top: 6px; }
.key { display: inline-flex; gap: 6px; align-items: center; } .key i { width: 10px; height: 10px; border-radius: 2px; display: inline-block; }
.none { color: var(--lo); margin: 0; }
</style></head><body><main>
<h1>Strukt downloads</h1>
<div class="meta"><span>${esc(email || 'Signed in')}</span>${range('All time', '')}${range('90 days', '90')}${range('30 days', '30')}${range('7 days', '7')}
<span class="key"><i class="d"></i>New downloads</span><span class="key"><i class="u"></i>Updates</span></div>
<div class="tiles">
<div class="tile"><b>${fmt(s.totals.downloads)}</b><span>New downloads (DMG)</span></div>
<div class="tile"><b>${fmt(s.totals.updates)}</b><span>Updates (ZIP)</span></div>
<div class="tile"><b>${fmt(all)}</b><span>All files served</span></div>
<div class="tile"><b>${share}%</b><span>Of files served were updates</span></div>
</div>
${dayChart(s.by.day, now)}
<div class="grid">${table('version', s.by.version)}${table('arch', s.by.arch)}${table('country', s.by.country, 30)}${table('referrer', s.by.referrer, 30)}</div>
${table('day', s.by.day, 90)}
<p class="none">Counted by the downloads Worker: one per file served, as daily totals. No IP addresses or personal data. Raw data: <a href="/stats.json${picked ? `?days=${esc(picked)}` : ''}">stats.json</a>.</p>
</main></body></html>`;
}
