/**
 * Finds a meeting link in an event's text. Only https links to known meeting hosts count: a
 * javascript:, file:, data: or plain http link is never offered as Join.
 */
const MEETING_HOSTS = [
  'meet.google.com',
  'zoom.us',
  'zoomgov.com',
  'teams.microsoft.com',
  'teams.live.com',
  'webex.com',
  'whereby.com',
  'meet.jit.si',
  'gotomeeting.com',
  'chime.aws',
  'around.co',
  'bluejeans.com',
  'discord.gg',
  'app.slack.com',
] as const;

/** True when the host is a meeting host or one of its subdomains. */
export function isMeetingHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  return MEETING_HOSTS.some((m) => h === m || h.endsWith(`.${m}`));
}

/** Characters that end a link inside free text. */
const STOP = new Set([
  ' ',
  '\t',
  '\n',
  '\r',
  '<',
  '>',
  '"',
  "'",
  '(',
  ')',
  '[',
  ']',
  '{',
  '}',
  '|',
  '\\',
  '^',
  '`',
]);
const TRAILING = new Set(['.', ',', ';', ':', '!', '?']);

/** Every https URL in a text, in order, at most 50. */
export function httpsLinks(text: string): string[] {
  const out: string[] = [];
  const lower = text.toLowerCase();
  let from = 0;
  while (out.length < 50) {
    const at = lower.indexOf('https://', from);
    if (at < 0) break;
    let end = at;
    while (end < text.length && !STOP.has(text[end]!)) end++;
    while (end > at && TRAILING.has(text[end - 1]!)) end--;
    out.push(text.slice(at, end));
    from = end + 1;
  }
  return out;
}

/** A safe meeting link: https, a meeting host, no user name or password. */
export function safeJoinUrl(raw: string): string | undefined {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return undefined;
  if (!isMeetingHost(url.hostname)) return undefined;
  return url.href;
}

/** The first meeting link in the fields, in the order given. */
export function findJoinLink(fields: readonly (string | undefined)[]): string | undefined {
  for (const field of fields) {
    if (!field) continue;
    for (const link of httpsLinks(field.slice(0, 20_000))) {
      const safe = safeJoinUrl(link);
      if (safe) return safe;
    }
  }
  return undefined;
}
