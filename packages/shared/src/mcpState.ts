/**
 * One MCP server's state as every screen shows it: the project page's Connections and
 * Overview, dashboards, the chat's cards and Settings › Connections. Each blocked state has a
 * plain reason and one fix, so the same server never says "Not answering" in one place and
 * why in another. Pure and browser-safe: the engine's tools and the window share it.
 */

/** A server as the engine's MCP host shows it, with the fields its state reads. */
export interface McpStateInput {
  id: string;
  displayName: string;
  transport: 'stdio' | 'http' | 'sse' | 'api';
  status: 'unchecked' | 'connected' | 'failed' | 'needs_auth';
  error: string | null;
  enabled: boolean;
  /** Variables or headers; secrets are named, never valued. */
  env?: { name: string; secret: boolean }[];
  oauth?: boolean;
  /** For one project: it turned the server off for itself. */
  off?: boolean;
  /** For one project: whether its entry in the repo is the one you confirmed. */
  repoState?: 'ok' | 'changed' | 'removed' | 'unreadable';
  repoKey?: string | null;
}

/** What resolves a blocked state. Each screen runs the same fix the same way. */
export type McpFix =
  /** Open Terminal on the install, then check again when the window is back in front. */
  | { kind: 'install'; tool: 'uv' | 'Node.js'; terminal: 'uv-install' | 'node-install' }
  /**
   * Ask for these secrets, saved to the Keychain. `renew` when the server turned the old one down
   * (Update key). `add` when the server doesn't name the secret yet: the name is a guess you can
   * change, and saving adds it to the server (No key set).
   */
  | { kind: 'secret'; names: string[]; renew: boolean; add?: boolean }
  /** Sign in through the browser. */
  | { kind: 'sign-in' }
  /** Add a token or secret header in the server's settings. */
  | { kind: 'settings' }
  /** Start it again and list its tools. */
  | { kind: 'check' }
  /** Turn the server on. */
  | { kind: 'turn-on' }
  /** Turn it on again for this project. */
  | { kind: 'turn-on-here' }
  /** Look at the repo's changed entry, and confirm it. */
  | { kind: 'review-change'; key: string }
  /** Confirm the repo's entry on this Mac: it starts only after you say yes. */
  | { kind: 'add-from-repo'; key: string }
  /** Find it in the MCP Registry and add it, after you saw what it runs. */
  | { kind: 'add'; search: string };

export type McpTone = 'ok' | 'warn' | 'bad' | 'off';

export interface McpState {
  id: string;
  displayName: string;
  /** Dashboards, chats and sessions can use it now. */
  ready: boolean;
  tone: McpTone;
  /** A few words for a badge: "Connected", "Needs uv", "Needs the Resend MCP server". */
  label: string;
  /** Why, in a sentence, when it isn't ready (or a note when it is). */
  reason: string | null;
  fix: McpFix | null;
  /** The fix's button, saying exactly what happens. */
  fixLabel: string | null;
}

const RUNNERS: Record<string, McpFix & { kind: 'install' }> = {
  uv: { kind: 'install', tool: 'uv', terminal: 'uv-install' },
  'Node.js': { kind: 'install', tool: 'Node.js', terminal: 'node-install' },
};

/** The install a server's error asks for ("… It comes with uv."), when Strukt can open it. */
export function installFor(error: string | null | undefined): (McpFix & { kind: 'install' }) | null {
  const tool = error ? /It comes with (uv|Node\.js)\b/.exec(error)?.[1] : undefined;
  return tool ? RUNNERS[tool]! : null;
}

/**
 * The error a server gets when a secret it needs isn't in the Keychain yet. `secretsNamedIn`
 * reads the names back, so the fix can ask for exactly those.
 */
export function needsSecretsText(displayName: string, names: readonly string[]): string {
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
  return `${displayName} needs ${list} before it starts. Add ${names.length > 1 ? 'them' : 'it'} in the server's settings.`;
}

/** The secret names in a `needsSecretsText` error, or none. */
export function secretsNamedIn(error: string | null | undefined): string[] {
  const m = error ? / needs ([A-Za-z0-9_, -]+?) before it starts\./.exec(error) : null;
  if (!m) return [];
  return m[1]!
    .split(/, | and /)
    .map((s) => s.trim())
    .filter((s) => /^[A-Za-z0-9_-]{1,64}$/.test(s));
}

/**
 * The error of a server that turned the key it was given down (UF-009): "this key doesn't work",
 * with Update key as the fix.
 */
export function rejectedKeyText(displayName: string, why?: string | null): string {
  return `${displayName} rejected its key${why ? `: ${why}` : ''}. Update the key.`;
}
export const isRejectedKey = (error: string | null | undefined): boolean =>
  Boolean(error && / rejected its key\b/.test(error));

/**
 * The error of a server that runs with no key at all and whose calls come back unauthorized
 * (UF-019). Names the variable it likely reads, so the fix can ask for it.
 */
export function noKeyText(displayName: string, why: string | null | undefined, guess: string): string {
  return `${displayName} has no key set${why ? `: ${why}` : ''}. It likely reads ${guess}. Add it.`;
}
/** The variable a `noKeyText` error names, or null when it isn't one. */
export function noKeyNameIn(error: string | null | undefined): string | null {
  const m = error
    ? / has no key set\b.*? It likely reads ([A-Za-z_][A-Za-z0-9_]{0,63})\. Add it\.$/.exec(error)
    : null;
  return m ? m[1]! : error && / has no key set\b/.test(error) ? '' : null;
}

/**
 * The variable a server with no key likely reads: one a message names (`RESEND_API_KEY`), else
 * `<SERVICE>_API_KEY` from its name. A guess you can change before saving.
 */
export function keyNameFor(displayName: string, hint = ''): string {
  const named = /\b[A-Z][A-Z0-9]*_(?:[A-Z0-9]+_)*(?:API_KEY|KEY|TOKEN|SECRET)\b/.exec(hint);
  if (named) return named[0];
  const service = serviceOf(displayName)
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return `${service || 'SERVICE'}_API_KEY`;
}

/** The service a server reaches, from its name: "Resend MCP" → "Resend". */
export const serviceOf = (displayName: string): string =>
  displayName.replace(/\s+(mcp(\s+server)?|server)$/i, '').trim() || displayName;

/** What kind of secret a name holds, in plain words. */
export function secretKind(name: string): string {
  if (/api[_-]?key|apikey/i.test(name)) return 'API key';
  if (/^authorization$|token|bearer|pat$/i.test(name)) return 'access token';
  if (/password|passwd/i.test(name)) return 'password';
  if (/secret/i.test(name)) return 'secret';
  return `${name} value`;
}

/**
 * One line on why a server asks for a secret, and that it is the server's own, not a project
 * variable: "The Resend server needs your Resend API key to reach your account. It stays in
 * your Keychain."
 */
export function secretWhy(displayName: string, name: string, kind: 'server' | 'api' = 'server'): string {
  const service = serviceOf(displayName);
  if (kind === 'api')
    return `Strukt sends your ${service} ${secretKind(name)} with each call to ${service}. It stays in your Keychain.`;
  return `The ${service} server needs your ${service} ${secretKind(name)} to reach your account. It stays in your Keychain.`;
}

/** Said under every secret field, so nobody mistakes it for a project's environment. */
export const SECRET_SCOPE_NOTE =
  "Only this server reads it, when it starts. It isn't a project variable and never goes in a file.";

const FIX_LABEL = (fix: McpFix, ctx: { projectName?: string }): string => {
  switch (fix.kind) {
    case 'install':
      return `Install ${fix.tool}…`;
    case 'secret':
      return fix.renew
        ? 'Update key'
        : fix.add
          ? 'Add its key'
          : fix.names.length === 1
            ? `Add the ${secretKind(fix.names[0]!)}`
            : 'Add its secrets';
    case 'sign-in':
      return 'Sign in';
    case 'settings':
      return 'Open its settings';
    case 'check':
      return 'Check again';
    case 'turn-on':
      return 'Turn on';
    case 'turn-on-here':
      return ctx.projectName ? `Turn on for ${ctx.projectName}` : 'Turn on here';
    case 'review-change':
      return 'Review the change';
    case 'add-from-repo':
      return 'Review and add';
    case 'add':
      return 'Add server…';
  }
};

const state = (
  s: { id: string; displayName: string },
  tone: McpTone,
  label: string,
  reason: string | null,
  fix: McpFix | null,
  ctx: { projectName?: string },
): McpState => ({
  id: s.id,
  displayName: s.displayName,
  ready: tone === 'ok',
  tone,
  label,
  reason,
  fix,
  fixLabel: fix ? FIX_LABEL(fix, ctx) : null,
});

/** A server's state, its reason and its fix. */
export function serverState(s: McpStateInput, ctx: { projectName?: string } = {}): McpState {
  const secrets = (s.env ?? []).filter((e) => e.secret).map((e) => e.name);
  const repoKey = s.repoKey ?? s.id;
  if (s.repoState === 'changed')
    return state(
      s,
      'warn',
      'Changed in the repo',
      "Its entry in the repo's .strukt/mcp.json changed since you confirmed it. Nothing uses it until you look at the change.",
      { kind: 'review-change', key: repoKey },
      ctx,
    );
  if (s.repoState === 'removed')
    return state(
      s,
      'bad',
      'Removed from the repo',
      "It's no longer in the repo's .strukt/mcp.json, so nothing uses it here.",
      null,
      ctx,
    );
  if (s.repoState === 'unreadable')
    return state(
      s,
      'bad',
      "Can't read its entry in the repo",
      "Its entry in the repo's .strukt/mcp.json has a mistake. Nothing uses it until the file is fixed.",
      null,
      ctx,
    );
  if (!s.enabled)
    return state(s, 'off', 'Turned off', "Nothing calls it while it's off.", { kind: 'turn-on' }, ctx);
  if (s.off)
    return state(
      s,
      'off',
      ctx.projectName ? `Off for ${ctx.projectName}` : 'Off for this project',
      'This project turned it off for itself.',
      { kind: 'turn-on-here' },
      ctx,
    );
  if (s.status === 'connected') return state(s, 'ok', 'Connected', s.error, null, ctx);
  if (s.status === 'needs_auth') {
    // Runs with no key and its calls come back unauthorized: say so, never "Connected".
    const guess = noKeyNameIn(s.error);
    if (guess !== null)
      return state(
        s,
        'warn',
        'No key set',
        s.error,
        { kind: 'secret', names: guess ? [guess] : [], renew: false, add: true },
        ctx,
      );
    // It has a key and turned it down: this key doesn't work.
    if (isRejectedKey(s.error) && secrets.length)
      return state(
        s,
        'bad',
        "Key doesn't work",
        s.error,
        { kind: 'secret', names: secrets, renew: true },
        ctx,
      );
    const missing = secretsNamedIn(s.error);
    if (missing.length)
      return state(
        s,
        'warn',
        missing.length === 1 ? `Needs its ${secretKind(missing[0]!)}` : 'Needs its secrets',
        s.error,
        { kind: 'secret', names: missing, renew: false },
        ctx,
      );
    if (s.oauth)
      return state(
        s,
        'warn',
        'Needs a sign-in',
        s.error ?? `${s.displayName} needs you to sign in through the browser.`,
        { kind: 'sign-in' },
        ctx,
      );
    // A server with an address and no token signs in through the browser.
    const browser = !secrets.length && (s.transport === 'http' || s.transport === 'sse');
    return state(
      s,
      'warn',
      browser ? 'Needs a sign-in' : secrets.length ? "Key doesn't work" : 'Needs a new token',
      s.error ?? `${s.displayName} turned the sign-in down.`,
      secrets.length
        ? { kind: 'secret', names: secrets, renew: true }
        : // A server with an address can still sign in through the browser.
          s.transport === 'http' || s.transport === 'sse'
          ? { kind: 'sign-in' }
          : { kind: 'settings' },
      ctx,
    );
  }
  if (s.status === 'failed') {
    const install = installFor(s.error);
    if (install) return state(s, 'bad', `Needs ${install.tool}`, s.error, install, ctx);
    return state(
      s,
      'bad',
      'Not answering',
      s.error ?? `${s.displayName} didn't answer when Strukt started it.`,
      { kind: 'check' },
      ctx,
    );
  }
  return state(
    s,
    'warn',
    'Not checked yet',
    s.error ?? 'Strukt starts it once to list its tools.',
    { kind: 'check' },
    ctx,
  );
}

/** A name for a server Strukt only knows by its id: `resend` → "Resend". */
const nameOf = (id: string) =>
  id
    .split('-')
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(' ') || id;

/**
 * A server a dashboard or a chat needs that isn't added on this Mac. From the repo's
 * `.strukt/mcp.json` when it is there (confirm it), else from the MCP Registry (add it).
 */
export function missingServerState(
  id: string,
  from: {
    pending?: { key: string; displayName: string; reason: 'new' | 'changed' } | null;
    displayName?: string;
  } = {},
): McpState {
  const displayName = from.pending?.displayName ?? from.displayName ?? nameOf(id);
  const label = `Needs the ${serviceOf(displayName)} MCP server`;
  if (from.pending)
    return state(
      { id, displayName },
      'warn',
      label,
      from.pending.reason === 'changed'
        ? "It's in the repo's .strukt/mcp.json, changed since you confirmed it."
        : "It's in the repo's .strukt/mcp.json, waiting for you to confirm it on this Mac.",
      from.pending.reason === 'changed'
        ? { kind: 'review-change', key: from.pending.key }
        : { kind: 'add-from-repo', key: from.pending.key },
      {},
    );
  return state(
    { id, displayName },
    'bad',
    label,
    `No server called ${id} is added on this Mac.`,
    { kind: 'add', search: serviceOf(displayName) },
    {},
  );
}

/**
 * The state of every server a dashboard (or a chat) names, by id: added ones from the host's
 * views, missing ones from the repo's waiting entries.
 */
export function statesFor(
  ids: readonly string[],
  servers: readonly McpStateInput[],
  pending: readonly { key: string; displayName: string; reason: 'new' | 'changed' }[] = [],
  ctx: { projectName?: string } = {},
): Map<string, McpState> {
  const out = new Map<string, McpState>();
  for (const id of ids) {
    if (out.has(id)) continue;
    const s = servers.find((x) => x.id === id);
    out.set(
      id,
      s
        ? serverState(s, ctx)
        : missingServerState(id, { pending: pending.find((p) => p.key === id) ?? null }),
    );
  }
  return out;
}
