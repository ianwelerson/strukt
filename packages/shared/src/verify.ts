/**
 * Small, pure pieces of verification (D14) that the daemon, the checks browser, the policy
 * guard and the app all read the same way: screen sizes, flows, preview URLs, the files that
 * aren't UI and the requests that create real data. No Node imports: the renderer uses these.
 */

export interface ScreenSize {
  width: number;
  height: number;
}

/** Used when neither the project nor its design reference names sizes. */
export const DEFAULT_SCREEN_SIZES: readonly ScreenSize[] = [
  { width: 375, height: 812 },
  { width: 820, height: 1180 },
  { width: 1280, height: 800 },
];

export const sizeLabel = (s: ScreenSize): string => `${s.width}×${s.height}`;

/**
 * Reads sizes written as `375×812, 1280x800` (× or x, separated by commas, spaces or lines).
 * Throws on a size it can't read, so a typo never silently drops one.
 */
export function parseScreenSizes(text: string): ScreenSize[] {
  const out: ScreenSize[] = [];
  for (const part of text.split(/[,;\n]+/)) {
    const t = part.trim();
    if (!t) continue;
    const m = /^(\d{2,5})\s*[x×]\s*(\d{2,5})$/i.exec(t);
    if (!m) throw new Error(`"${t}" isn't a screen size. Write it like 375×812.`);
    const width = Number(m[1]);
    const height = Number(m[2]);
    if (width < 200 || height < 200 || width > 7680 || height > 7680)
      throw new Error(`${t} is outside 200 to 7680 pixels.`);
    if (!out.some((s) => s.width === width && s.height === height)) out.push({ width, height });
  }
  return out;
}

// Flows ----------------------------------------------------------------------------------------

/** One step of a walk through the page: what a person would do, in order. */
export type FlowStep =
  | { do: 'goto'; path: string }
  | { do: 'click'; target: string }
  | { do: 'hover'; target: string }
  | { do: 'type'; target: string; text: string }
  | { do: 'press'; key: string }
  | { do: 'select'; target: string; value: string }
  | { do: 'scroll'; by: number }
  | { do: 'wait'; ms: number }
  | { do: 'waitFor'; target: string };

const FLOW_VERBS = ['goto', 'click', 'hover', 'type', 'press', 'select', 'scroll', 'wait', 'wait-for'];

/**
 * Reads a flow, one step per line: `click text=Yearly`, `hover .menu`, `type #email {testEmail}`,
 * `press Enter`, `select #plan pro`, `scroll 600`, `wait 500`, `wait-for [data-ready]`,
 * `goto /pricing`. Lines starting with # are notes. `{testEmail}` becomes the project's test
 * email. Throws on a line it can't read.
 */
export function parseFlow(text: string, vars: { testEmail?: string } = {}): FlowStep[] {
  const steps: FlowStep[] = [];
  for (const [i, raw] of text.split('\n').entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const sub = line.replaceAll('{testEmail}', vars.testEmail || 'test@example.com');
    const m = /^(\S+)\s*(.*)$/.exec(sub)!;
    const verb = m[1]!.toLowerCase();
    const rest = m[2]!.trim();
    const bad = (why: string) => new Error(`Flow line ${i + 1} (${line}): ${why}`);
    if (!FLOW_VERBS.includes(verb)) throw bad(`start with one of ${FLOW_VERBS.join(', ')}.`);
    const needs = () => {
      if (!rest) throw bad('says what to act on.');
    };
    switch (verb) {
      case 'goto':
        needs();
        if (!rest.startsWith('/')) throw bad('goes to a path on the same site, like /pricing.');
        steps.push({ do: 'goto', path: rest });
        break;
      case 'click':
      case 'hover':
        needs();
        steps.push({ do: verb, target: rest });
        break;
      case 'wait-for':
        needs();
        steps.push({ do: 'waitFor', target: rest });
        break;
      case 'type':
      case 'select': {
        const t = /^(\S+)\s+(.+)$/.exec(rest);
        if (!t) throw bad('names a field and the text.');
        steps.push(
          verb === 'type'
            ? { do: 'type', target: t[1]!, text: t[2]! }
            : { do: 'select', target: t[1]!, value: t[2]! },
        );
        break;
      }
      case 'press':
        needs();
        steps.push({ do: 'press', key: rest });
        break;
      case 'scroll': {
        const by = Number(rest || '600');
        if (!Number.isFinite(by)) throw bad('scrolls by a number of pixels.');
        steps.push({ do: 'scroll', by });
        break;
      }
      case 'wait': {
        const ms = Number(rest || '500');
        if (!Number.isFinite(ms) || ms < 0 || ms > 20_000) throw bad('waits 0 to 20000 ms.');
        steps.push({ do: 'wait', ms });
        break;
      }
    }
  }
  return steps;
}

// Preview URLs ---------------------------------------------------------------------------------

export interface PreviewVars {
  branch: string;
  sha: string;
  /** The PR number, once there is one. */
  pr?: number | null;
}

/** A branch as preview hosts usually put it in a host name: lowercase letters, digits, dashes. */
export const branchSlug = (branch: string) =>
  branch
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 63);

/**
 * Fills a preview URL template: `{branch}`, `{slug}` (the branch for a host name), `{sha}`,
 * `{short}` (7 characters) and `{pr}`. Null while it needs a PR number that doesn't exist yet.
 */
export function previewUrl(template: string, vars: PreviewVars): string | null {
  if (template.includes('{pr}') && !vars.pr) return null;
  return template
    .replaceAll('{branch}', encodeURIComponent(vars.branch))
    .replaceAll('{slug}', branchSlug(vars.branch))
    .replaceAll('{sha}', vars.sha)
    .replaceAll('{short}', vars.sha.slice(0, 7))
    .replaceAll('{pr}', String(vars.pr ?? ''));
}

/** True when the template's URL changes with each commit, so the URL itself names the commit. */
export const templateNamesCommit = (template: string) => /\{(sha|short)\}/.test(template);

/** What Strukt saw of a preview: where it is and, when it can tell, which commit it serves. */
export interface PreviewSeen {
  url: string;
  state: 'ready' | 'building' | 'failed' | 'missing';
  /** The commit it was built from, when the host or the page says. */
  sha?: string | null;
  /** When it was deployed (epoch ms), when the host says. */
  deployedAt?: number | null;
  /** Where that came from, for the reason shown ("the code host's deployments"). */
  source?: string;
}

export type PreviewVerdict = 'ready' | 'stale' | 'building' | 'failed' | 'missing' | 'unknown';

/**
 * Is this preview of the commit? By the commit it names, else by when it was deployed: one
 * deployed before the commit can't contain it. Without either Strukt can't tell (`unknown`).
 */
export function judgePreview(
  seen: PreviewSeen | null,
  commit: { sha: string; committedAt: number },
): PreviewVerdict {
  if (!seen || seen.state === 'missing') return 'missing';
  if (seen.state === 'failed') return 'failed';
  if (seen.state === 'building') return 'building';
  if (seen.sha) {
    const a = seen.sha.toLowerCase();
    const b = commit.sha.toLowerCase();
    return a.length >= 7 && (b.startsWith(a) || a.startsWith(b)) ? 'ready' : 'stale';
  }
  if (typeof seen.deployedAt === 'number') return seen.deployedAt >= commit.committedAt ? 'ready' : 'stale';
  return 'unknown';
}

/** How long Strukt waits for a commit's preview before saying what did deploy. */
export const PREVIEW_WAIT_MS = 8 * 60_000;

export interface PreviewWait {
  verdict: PreviewVerdict;
  seen: PreviewSeen | null;
  waitedMs: number;
}

/**
 * Looks for the commit's preview until it is ready, it failed, Strukt can't tell, or the cap
 * runs out (8 minutes). Stale, building and missing previews keep it waiting.
 */
export async function waitForPreview(
  lookup: () => Promise<PreviewSeen | null>,
  commit: { sha: string; committedAt: number },
  opts: {
    capMs?: number;
    everyMs?: number;
    signal?: AbortSignal;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
    onSeen?: (seen: PreviewSeen | null, verdict: PreviewVerdict) => void;
  } = {},
): Promise<PreviewWait> {
  const now = opts.now ?? Date.now;
  const cap = opts.capMs ?? PREVIEW_WAIT_MS;
  const every = opts.everyMs ?? 10_000;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const started = now();
  let seen: PreviewSeen | null = null;
  let verdict: PreviewVerdict = 'missing';
  for (;;) {
    if (opts.signal?.aborted) break;
    try {
      seen = await lookup();
    } catch {
      seen = null;
    }
    verdict = judgePreview(seen, commit);
    opts.onSeen?.(seen, verdict);
    if (verdict === 'ready' || verdict === 'failed' || verdict === 'unknown') break;
    if (now() - started + every > cap) break;
    await sleep(every);
  }
  return { verdict, seen, waitedMs: now() - started };
}

// Globs ----------------------------------------------------------------------------------------

/** `**` crosses folders, `*` and `?` stay in one; a pattern without / matches the file name anywhere. */
export function globToRegExp(pattern: string): RegExp {
  const p = pattern.trim().replace(/^\.\//, '');
  let re = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i]!;
    if (c === '*') {
      if (p[i + 1] === '*') {
        i++;
        if (p[i + 1] === '/') {
          i++;
          re += '(?:.*/)?';
        } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(p.includes('/') ? `^${re}$` : `(?:^|/)${re}$`);
}

/** Splits a list written with commas or lines. */
export const listOf = (text: string): string[] =>
  text
    .split(/[,\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

/** Files that don't change what the UI looks like, by default. */
export const DEFAULT_NON_UI_FILES = '**/*.test.*, **/*.spec.*, **/*.md, docs/**, **/__tests__/**';

/** True when every changed file matches one of the non-UI patterns. */
export function onlyNonUi(files: readonly string[], patterns: string): boolean {
  if (!files.length) return true;
  const res = listOf(patterns).map(globToRegExp);
  return files.every((f) => res.some((r) => r.test(f)));
}

// Requests that create real data (D14.4) ----------------------------------------------------

export interface RequestRule {
  /** Upper case, or `*` for any method. */
  method: string;
  /** A path pattern (`/api/billing/*`), or a whole URL pattern when it has a host. */
  pattern: string;
  /** The line as written. */
  text: string;
}

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', '*'];

/** Reads rules written one per line or comma: `POST /api/billing/*`, `DELETE /api/users/*`. */
export function parseRequestRules(text: string): RequestRule[] {
  return listOf(text).map((line) => {
    const m = /^([A-Za-z*]+)\s+(\S+)$/.exec(line);
    const method = m ? m[1]!.toUpperCase() : '*';
    if (m && !METHODS.includes(method))
      throw new Error(`"${line}": start with a method (POST, PUT, PATCH, DELETE) or *.`);
    const pattern = m ? m[2]! : line;
    if (!pattern.startsWith('/') && !/^https?:\/\//.test(pattern))
      throw new Error(`"${line}": the path starts with /, like POST /api/billing/*.`);
    return { method, pattern, text: line };
  });
}

/** The rule a request matches, if any. `*` in a pattern stays within one path segment; `**` crosses. */
export function matchRequest(
  rules: readonly RequestRule[],
  method: string,
  url: string,
): RequestRule | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  const m = method.toUpperCase();
  return rules.find((r) => {
    if (r.method !== '*' && r.method !== m) return false;
    // Both forms contain a slash, so the pattern is anchored at both ends.
    const subject = /^https?:\/\//.test(r.pattern) ? `${parsed.origin}${parsed.pathname}` : parsed.pathname;
    return globToRegExp(r.pattern).test(subject);
  });
}
