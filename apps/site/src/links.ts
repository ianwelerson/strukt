/** Off until the repo is public: every GitHub link shows, disabled, with Coming soon. */
export const GITHUB_OPEN = false;

/** Where the site links outside itself. */
export const REPO = 'https://github.com/ianwelerson/strukt';
export const LINKS = {
  repo: REPO,
  docs: `${REPO}/tree/main/docs/user`,
  releases: `${REPO}/releases`,
  issues: `${REPO}/issues`,
  discussions: `${REPO}/discussions`,
  fork: `${REPO}/fork`,
  license: `${REPO}/blob/main/LICENSE`,
} as const;
