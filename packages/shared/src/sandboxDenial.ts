/**
 * Reads what the OS sandbox blocked out of a tool's output. A write the sandbox refuses fails
 * with EPERM ("Operation not permitted"), which tools print with the path. Strukt shows the
 * path and what to do instead, so a blocked write is never a silent mystery.
 */

/** A line that says a file operation wasn't permitted. */
const DENIED = /operation not permitted|\bEPERM\b/i;
/** An absolute path, as tools quote it: bare, in quotes, or before a colon. */
const PATH = /(?:^|[\s'"`(=])((?:\/[^\s'"`:,)]+)+)/g;

/** The paths the sandbox refused, in the order the output names them. At most 5. */
export function sandboxDeniedPaths(output: string): string[] {
  const found: string[] = [];
  for (const line of output.split('\n')) {
    const denied = DENIED.exec(line);
    if (!denied) continue;
    // "sh: /a/b: Operation not permitted" names the refused path last before the error (the
    // program's own path comes first); "EPERM: …, open '/a/b'" names it after.
    const paths = [...line.matchAll(PATH)]
      .map((m) => ({ at: m.index + m[0].indexOf(m[1]!), p: m[1]!.replace(/[.;]+$/, '') }))
      .filter((x) => x.p.length > 1);
    const before = paths.filter((x) => x.at < denied.index);
    const p = (before.at(-1) ?? paths.find((x) => x.at > denied.index))?.p;
    if (p && !found.includes(p)) found.push(p);
    if (found.length >= 5) break;
  }
  return found;
}

const tilde = (p: string, home?: string) =>
  home && (p === home || p.startsWith(`${home}/`)) ? `~${p.slice(home.length)}` : p;

/** What to do when gh failed for want of a sign-in. */
const GH_HINT =
  "gh has no GitHub sign-in in a space. Call Strukt's github tool with the same arguments for read-only commands (pr view, pr list, pr checks, run view, api GET). To open a PR, call open_draft_pr after push_branch. Ask the user for anything else that changes GitHub.";

/** What to do instead of `gh pr create`, which never has a sign-in in a space. */
const OPEN_PR_HINT =
  "gh pr create can't sign in from a space. Call Strukt's open_draft_pr tool with a title and body after push_branch. It asks the user, then opens a draft PR.";

/** What to do about access the sandbox blocked to `p`. */
function hint(p: string, home?: string): string {
  const rel = home && p.startsWith(`${home}/`) ? p.slice(home.length + 1) : null;
  if (/\/\.turbo\/cache(\/|$)/.test(p))
    return 'Turbo writes its cache in the main checkout from a worktree. Set TURBO_CACHE_DIR to .turbo/cache in the space, as Strukt does for its own sessions.';
  if (/\/(\.claude\/(settings[^/]*\.json|hooks)|\.mcp\.json|\.vscode|\.strukt\/rules)(\/|$)/i.test(p))
    return 'Agent settings, hooks and editor tasks in the project are managed by Strukt. Change them in Settings or ask the user.';
  if (/\/Library\/Developer\/Xcode\/DerivedData(\/|$)/.test(p))
    return "Build with -derivedDataPath build/DerivedData to keep Xcode's output in the space.";
  if (/\/\.git\/refs\/heads\//.test(p))
    return "Branches that were there when the session started stay as they are: the base, other spaces' and the user's. Work on the space's branch or make a new one.";
  if (/\/\.git\/worktrees(\/|$)/.test(p))
    return "Agents can't add or change git worktrees. Other work goes in another space: ask the user to start one.";
  if (/\/\.git\/(config|hooks|info|HEAD|packed-refs|modules|commondir)(\/|$)/.test(p))
    return "The repository's git config and hooks stay as they are, so nothing an agent sets runs later in your own git. Ask the user to change it.";
  if (rel && /^\.ssh(\/|$)/.test(rel))
    return "Agents never read SSH keys. ssh signs in through the user's SSH agent instead: if it has no key, ask the user to run ssh-add in their terminal.";
  if (rel && /^\.config\/gh(\/|$)/.test(rel)) return GH_HINT;
  if (rel && /^\.npmrc$/.test(rel))
    return 'Registry tokens never reach agents. Packages that need no token install as usual. Ask the user to run installs that need a token in the space terminal.';
  if (rel && /^Library\/Keychains(\/|$)/.test(rel))
    return 'The Keychain stays out of reach of agents on purpose. Ask the user.';
  if (
    rel &&
    /^(\.aws|\.azure|\.config\/(gcloud|glab-cli)|\.kube|\.gnupg|\.netrc|\.git-credentials|\.docker\/config\.json)(\/|$)/.test(
      rel,
    )
  )
    return 'Credentials stay out of reach of agents on purpose. Ask the user to run it.';
  if (rel && /^Library\/Caches\/ms-playwright(\/|$)/.test(rel))
    return 'Browsers already installed work. Ask the user to run npx playwright install in their terminal for new ones.';
  if (/^\/(opt\/homebrew|usr\/local\/(Cellar|Homebrew|bin|lib))(\/|$)/.test(p))
    return 'Agents don’t install software on the Mac. Ask the user to install it.';
  if (
    rel &&
    /^(Library\/Caches|\.cache|\.npm|\.pnpm-store|\.yarn|\.bun|\.cargo|\.gradle|\.m2|go)(\/|$)/.test(rel)
  )
    return "Strukt points package-manager caches at its own folder, and this tool didn't use it. Set its cache to a folder in the space or in $TMPDIR.";
  return 'Agents write only in the space, temp folders and Strukt’s tool caches. Run it yourself in a terminal if it has to write there.';
}

/** Failures that aren't the sandbox's EPERM but come from what agents never get: keys, tokens, prompts. */
const SIGNALS: { test: RegExp; hint: string }[] = [
  {
    test: /Permission denied \(publickey|no such identity/i,
    hint: "ssh signs in through the user's SSH agent, and it has no key for this host. Ask the user to run ssh-add in their terminal, then try again.",
  },
  {
    test: /Could not open a connection to your authentication agent|SSH_AUTH_SOCK/i,
    hint: "This session can't reach an SSH agent. Ask the user to start one, or fetch over https for a public repository.",
  },
  {
    test: /Host key verification failed/i,
    hint: "ssh doesn't trust this host yet, and agents can't add hosts. Ask the user to connect once from their terminal.",
  },
  {
    test: /could not read (Username|Password) for|terminal prompts disabled|Authentication failed for 'https/i,
    hint: "This remote needs a sign-in agents never get. Fetch over ssh (git@host:owner/repo.git) or ask the user. Pushes go through Strukt's push_branch tool.",
  },
  {
    test: /\bE401\b|\bENEEDAUTH\b|ERR_PNPM_FETCH_40[13]|ERR_PNPM_NO_AUTH|401 Unauthorized|YN0041/i,
    hint: 'This registry needs a token, and registry tokens never reach agents. Ask the user to run this install in the space terminal.',
  },
  {
    test: /gh auth login|failed to read configuration: open .*\/\.config\/gh/i,
    hint: GH_HINT,
  },
];

/**
 * What an agent should do after a shell command failed on something it never gets (a key, a
 * token, a write outside the space), or null. `command` is the shell command, when known. Shown to the agent with the command's output, so it
 * takes another way or asks instead of trying the same thing again.
 */
export function agentShellHint(output: string, home?: string, command?: string): string | null {
  const hints: string[] = [];
  const add = (h: string) => {
    if (!hints.includes(h)) hints.push(h);
  };
  // `gh pr create` that failed, whatever gh printed: the PR tool is the way.
  if (
    command &&
    /\bgh\s+pr\s+create\b/.test(command) &&
    /auth|log ?in|token|error|fail|denied|not permitted/i.test(output)
  )
    add(OPEN_PR_HINT);
  for (const s of SIGNALS) if (s.test.test(output)) add(s.hint);
  const paths = sandboxDeniedPaths(output);
  for (const p of paths) add(hint(p, home));
  if (!hints.length) return null;
  const blocked = paths.length
    ? `The sandbox blocked ${paths
        .slice(0, 2)
        .map((p) => tilde(p, home))
        .join(', ')}. `
    : '';
  return `Strukt: ${blocked}${hints.slice(0, 2).join(' ')}`;
}

/**
 * One line for the timeline when the output shows something the sandbox blocked, or null. Paths
 * under `home` are shown with `~`.
 */
export function explainSandboxDenial(output: string, home?: string): string | null {
  return explainSandboxPaths(sandboxDeniedPaths(output), home);
}

/** The same line for paths already read out of the output. */
export function explainSandboxPaths(paths: readonly string[], home?: string): string | null {
  if (!paths.length) return null;
  const shown = paths.slice(0, 2).map((p) => tilde(p, home));
  const more = paths.length > 2 ? ` and ${paths.length - 2} more` : '';
  return `The sandbox blocked access to ${shown.join(', ')}${more}. ${hint(paths[0]!, home)}`;
}
