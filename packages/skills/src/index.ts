/** @strukt/skills: find, preview, install and manage agent skills per repo, through the Skills CLI. */
export const PACKAGE = '@strukt/skills' as const;
export * from './cli';
export * from './detect';
export * from './installed';
export * from './service';
export * from './targets';
