/** On: every GitHub link points at the public repo. Off shows them disabled, with Coming soon. */
export const GITHUB_OPEN = true;

/** Where the site links outside itself. */
export const REPO = 'https://github.com/ianwelerson/strukt';
export const LINKS = {
  repo: REPO,
  docs: 'https://docs.strukt.app',
  releases: `${REPO}/releases`,
  issues: `${REPO}/issues`,
  discussions: `${REPO}/discussions`,
  fork: `${REPO}/fork`,
  license: `${REPO}/blob/main/LICENSE`,
} as const;
