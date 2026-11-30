/** @strukt/provider-github: GitHub as a code host (repo info, PR status and checks, review requests). */
export const PACKAGE = '@strukt/provider-github' as const;
export * from './provider';
export * from './auth';
export * from './sshAlias';
export { createGitHubMentions, type GitHubMention } from './mentions';
