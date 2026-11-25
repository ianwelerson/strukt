/** @strukt/git: worktrees, branches and checkpoints for spaces. Every call runs git without a shell. */
export const PACKAGE = '@strukt/git' as const;
export * from './run';
export * from './repo';
export * from './worktree';
export * from './checkpoint';
export * from './snapshot';
export * from './diff';
export * from './boundedDiff';
export * from './hardened';
export * from './branch';
export * from './commitFiles';
export * from './hooks';
