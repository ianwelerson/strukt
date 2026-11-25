// What a change would lose. An AI change keeps everything the user didn't ask to remove: each
// widget, source, var and control, and every setting inside a widget or source it replaces. A plan
// that loses something goes back to the agent with the list, unless the agent quotes the user's
// own words asking for it (checked against what the user wrote).

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Every leaf path of a value, and each array's length. */
function leaves(v: unknown, at: string, out: Map<string, number | null>) {
  if (Array.isArray(v)) {
    out.set(at, v.length);
    v.forEach((x, i) => (isObj(x) || Array.isArray(x) ? leaves(x, `${at}[${i}]`, out) : undefined));
  } else if (isObj(v)) {
    for (const [k, x] of Object.entries(v))
      if (x !== undefined && x !== null) leaves(x, at ? `${at}.${k}` : k, out);
  } else out.set(at, null);
}

/** Settings inside one item that are gone after it was replaced. */
function dropped(before: unknown, after: unknown): string[] {
  const b = new Map<string, number | null>();
  const a = new Map<string, number | null>();
  leaves(before, '', b);
  leaves(after, '', a);
  const out: string[] = [];
  // An item past the end of a list that got shorter is counted in that list's line, not on its own.
  const gone = (path: string) =>
    [...path.matchAll(/\[(\d+)\]/g)].some((m) => {
      const list = path.slice(0, m.index);
      return a.has(list) && Number(m[1]) >= (a.get(list) ?? 0);
    });
  for (const [path, len] of b) {
    if (gone(path)) continue;
    if (!a.has(path)) {
      // Report the shallowest path only: a dropped "props" says enough, not each key in it.
      if (!out.some((p) => path.startsWith(`${p}.`) || path.startsWith(`${p}[`))) out.push(path);
    } else if (len !== null && (a.get(path) ?? 0) < len)
      out.push(
        `${len - (a.get(path) ?? 0)} of ${len} ${
          path
            .split('.')
            .pop()!
            .replace(/\[\d+\]$/, '') || 'items'
        }`,
      );
  }
  return out.filter((p) => !out.some((q) => q !== p && (p.startsWith(`${q}.`) || p.startsWith(`${q}[`))));
}

const label = (w: Obj) => {
  const props = isObj(w.props) ? w.props : {};
  const name = props.title ?? props.label;
  return typeof name === 'string' && name ? `${w.id} ("${name}")` : String(w.id);
};
const byId = (list: unknown) =>
  new Map(
    ((Array.isArray(list) ? list : []) as Obj[])
      .filter(isObj)
      .map((x) => [String(x.id ?? x.var ?? JSON.stringify(x)), x]),
  );

/** Everything in `before` that `after` no longer has, in plain words. */
export function losses(before: unknown, after: unknown): string[] {
  if (!isObj(before) || !isObj(after)) return [];
  const out: string[] = [];
  const bw = byId(before.widgets);
  const aw = byId(after.widgets);
  for (const [id, w] of bw) {
    const next = aw.get(id);
    if (!next) out.push(`the widget ${label(w)}`);
    else for (const p of dropped(w, next)) out.push(`${p} of the widget ${label(w)}`);
  }
  const bs = isObj(before.sources) ? before.sources : {};
  const as = isObj(after.sources) ? after.sources : {};
  for (const [id, src] of Object.entries(bs)) {
    if (!(id in as)) out.push(`the source ${id}`);
    else for (const p of dropped(src, as[id])) out.push(`${p} of the source ${id}`);
  }
  const bv = isObj(before.vars) ? before.vars : {};
  const av = isObj(after.vars) ? after.vars : {};
  for (const name of Object.keys(bv)) if (!(name in av)) out.push(`the var ${name}`);
  const bc = byId(before.controls);
  const ac = byId(after.controls);
  for (const [id] of bc) if (!ac.has(id)) out.push(`the control ${id}`);
  for (const k of ['description', 'refresh', 'controls'] as const)
    if (before[k] !== undefined && after[k] === undefined) out.push(`the dashboard's ${k}`);
  return [...new Set(out)];
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[“”"'‘’`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** The agent's quote is the user's own words asking for the removal: found in what they wrote. */
export function askedFor(quote: string | undefined, userWords: string[]): boolean {
  if (!quote) return false;
  const q = norm(quote).replace(/[.,;:!?]+$/, '');
  if (q.length < 8) return false;
  return userWords.some((w) => norm(w).includes(q));
}
