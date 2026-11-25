/**
 * Requests that create real data (D14.4). A project lists them ("POST /api/billing/*"); during
 * checks the browser answers them with a fake success, and the agent may never send them: a
 * command or tool call that would is refused before it runs.
 */
import { matchRequest, type RequestRule } from '@strukt/shared';

const URL_RE = /\bhttps?:\/\/[^\s'"`<>|;&)]+/g;
const HTTPIE_VERBS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

/** The method a command line sends with: an explicit one, else POST when it sends data. */
function methodOf(command: string): string {
  const explicit =
    /(?:^|\s)(?:-X|--request)[\s=]*['"]?([A-Za-z]+)/.exec(command)?.[1] ??
    /(?:^|\s)--method[\s=]+['"]?([A-Za-z]+)/.exec(command)?.[1] ??
    new RegExp(`(?:^|\\s)(?:https?|http)\\s+(${HTTPIE_VERBS.join('|')})\\s`, 'i').exec(command)?.[1];
  if (explicit) return explicit.toUpperCase();
  if (
    /(?:^|\s)(?:-d|--data(?:-\w+)?|-F|--form|--json|--post-data|--post-file|--body-data)(?:[\s=]|$)/.test(
      command,
    )
  )
    return 'POST';
  if (/\bfetch\s*\([^)]*method\s*:\s*['"](\w+)/i.test(command))
    return /\bfetch\s*\([^)]*method\s*:\s*['"](\w+)/i.exec(command)![1]!.toUpperCase();
  return 'GET';
}

/** The rule a command line would break, if any: every URL it names, with its method. */
export function realDataInCommand(command: string, rules: readonly RequestRule[]): RequestRule | undefined {
  if (!rules.length) return undefined;
  const method = methodOf(command);
  for (const url of command.match(URL_RE) ?? []) {
    const hit = matchRequest(rules, method, url);
    if (hit) return hit;
  }
  return undefined;
}

/** The rule a tool call would break: a `url` with a `method` (a browser or HTTP tool). */
export function realDataInTool(
  input: Record<string, unknown>,
  rules: readonly RequestRule[],
): RequestRule | undefined {
  if (!rules.length) return undefined;
  const url = typeof input.url === 'string' ? input.url : undefined;
  if (!url) return undefined;
  const method = typeof input.method === 'string' ? input.method : input.body !== undefined ? 'POST' : 'GET';
  return matchRequest(rules, method, url);
}
