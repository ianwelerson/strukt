/**
 * Which `gh` commands Strukt's github tool runs for an agent (ADR 0056). In a space, gh has no
 * sign-in: its token stays in your Keychain, where an agent could print it. The tool runs gh as
 * you, outside the sandbox, for commands that only read. Anything that changes GitHub stays with
 * you (pushes go through push_branch, draft PRs through open_draft_pr, merges are always yours).
 */

export type GithubVerdict = { ok: true } | { ok: false; reason: string };

/** Read-only subcommands, by command. */
const READS: Record<string, ReadonlySet<string>> = {
  pr: new Set(['view', 'list', 'diff', 'checks', 'status']),
  issue: new Set(['view', 'list', 'status']),
  run: new Set(['view', 'list']),
  workflow: new Set(['view', 'list']),
  repo: new Set(['view']),
  release: new Set(['view', 'list']),
  label: new Set(['list']),
  search: new Set(['repos', 'issues', 'prs', 'code', 'commits']),
  auth: new Set(['status']),
};

/** Options that take a value as the next word, anywhere in the command. */
const VALUE_OPTS = new Set([
  '-R',
  '--repo',
  '--hostname',
  '-H',
  '--header',
  '-q',
  '--jq',
  '-t',
  '--template',
  '--json',
  '-L',
  '--limit',
  '-s',
  '--state',
  '-A',
  '--author',
  '-a',
  '--assignee',
  '-l',
  '--label',
  '-B',
  '--base',
  '--head',
  '-b',
  '--branch',
  '-w',
  '--workflow',
  '-u',
  '--user',
  '-e',
  '--event',
  '-c',
  '--commit',
  '-j',
  '--job',
  '--search',
  '-S',
  '--app',
  '-X',
  '--method',
  '--cache',
  '--order',
  '--sort',
  '--owner',
  '--language',
  '--attempt',
  '--status',
  '--created',
  '--milestone',
  '--mention',
  '-m',
]);

/** Options never passed on: they open a browser on the Mac, print the token or wait forever. */
const NEVER =
  /^(--web|--show-token|--watch|--browser|--paginate-forever|--input|-f|-F|--field|--raw-field|--with-token)(=|$)/;

const NOT_READ =
  'The github tool only reads: pr view, list, diff, checks, status; issue view, list; run view, list; workflow view, list; repo view; release view, list; label list; search; auth status; api with GET. Ask the user for anything that changes GitHub. Pushes go through push_branch.';

/** What to do instead of `gh pr create`. */
export const OPEN_PR_INSTEAD =
  "Open a PR with Strukt's open_draft_pr tool instead: push with push_branch, then call open_draft_pr with a title and body. It asks the user and opens a draft.";

/**
 * Whether gh with these arguments only reads. Options are spelled as given; a value option with
 * `=` (`--repo=a/b`) counts as one word.
 */
export function githubReadOnly(args: readonly string[]): GithubVerdict {
  if (!args.length) return { ok: false, reason: 'Give the gh arguments, like ["pr", "view", "12"].' };
  if (args.length === 1 && /^(--version|version|--help|help)$/.test(args[0]!)) return { ok: true };
  const words: string[] = [];
  let method: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (NEVER.test(a)) return { ok: false, reason: `${a.split('=')[0]} isn't passed on. ${NOT_READ}` };
    if (a === '-t' && words[0] === 'auth') return { ok: false, reason: `-t isn't passed on. ${NOT_READ}` };
    if (/^(-X|--method)$/.test(a)) method = args[i + 1];
    else if (a.startsWith('--method=')) method = a.slice(9);
    else if (/^-X./.test(a)) method = a.slice(2);
    if (VALUE_OPTS.has(a)) {
      // `-w` is a workflow name for `run list`, but --web for most others: never passed as --web.
      i++;
      continue;
    }
    if (a.startsWith('-')) continue;
    words.push(a);
  }
  const [cmd, sub] = words;
  if (cmd === 'api') {
    if (method && method.toUpperCase() !== 'GET')
      return { ok: false, reason: `api ${method.toUpperCase()} changes GitHub. ${NOT_READ}` };
    if (!sub) return { ok: false, reason: 'Give the API path, like repos/{owner}/{repo}/pulls.' };
    if (/^\/?graphql$/i.test(sub))
      return { ok: false, reason: `GraphQL requests can change GitHub. Use a REST GET path. ${NOT_READ}` };
    return { ok: true };
  }
  if (cmd === 'pr' && sub === 'create') return { ok: false, reason: OPEN_PR_INSTEAD };
  if (!cmd || !READS[cmd]) return { ok: false, reason: NOT_READ };
  if (!sub || !READS[cmd].has(sub)) return { ok: false, reason: NOT_READ };
  // `pr view -w`, `issue list -w` open a browser.
  if (args.includes('-w') && !(cmd === 'run' && sub === 'list'))
    return { ok: false, reason: `-w opens a browser on the user's Mac. ${NOT_READ}` };
  return { ok: true };
}
