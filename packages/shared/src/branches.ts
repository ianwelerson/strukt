/** Branches nobody but you pushes to: environment bases and common long-lived branch names. */
export const BASE_PROTECTED_BRANCHES = ['main', 'master', 'develop', 'staging', 'production'] as const;

/**
 * True for protected branches: the base names, the project's environment bases, any segment
 * that starts with `release`, and the same under app prefixes (`web/main`). Case-insensitive.
 */
export function isProtectedBranch(branch: string, extra: readonly string[] = []): boolean {
  const name = branch
    .replace(/^\+/, '')
    .replace(/^refs\/heads\//, '')
    .toLowerCase();
  const all = [...BASE_PROTECTED_BRANCHES, ...extra].map((b) => b.toLowerCase());
  const segments = name.split('/');
  return all.includes(name) || segments.some((s) => all.includes(s) || s.startsWith('release'));
}
