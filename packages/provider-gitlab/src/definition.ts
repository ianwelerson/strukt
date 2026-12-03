/**
 * GitLab as an experimental integration (ADR 0034): built and registered only while its switch is
 * on, so one that is off is never asked anything.
 */
import { codeHostGaps, type ExperimentalProvider, type Fetch, type SecretSource } from '@strukt/providers';
import { createGitLabProvider, GITLAB_CAPABILITIES, GITLAB_MANIFEST } from './provider';

/**
 * What GitLab can't do yet: the capabilities it leaves off, and where GitLab's own model differs
 * from a PR's.
 */
export const GITLAB_GAPS: readonly string[] = [
  ...codeHostGaps(GITLAB_CAPABILITIES),
  'Reads checks from GitLab CI pipelines only',
  'Asking for changes needs a GitLab version that allows it. Older ones record a plain review',
];

/** The setting that holds GitLab's address. */
export const GITLAB_URL_SETTING = 'gitlab.url';

export interface GitLabDefinitionDeps {
  secrets: SecretSource;
  /** GitLab's address, read on each call (`gitlab.url`). */
  baseUrl: () => string;
  fetch?: Fetch;
}

export function gitlabDefinition(deps: GitLabDefinitionDeps): ExperimentalProvider<'code_host'> {
  return {
    manifest: GITLAB_MANIFEST,
    gaps: GITLAB_GAPS,
    // Its card asks for the address with the token: gitlab.com or your own server.
    addressSetting: GITLAB_URL_SETTING,
    create: () =>
      createGitLabProvider({
        secrets: deps.secrets,
        baseUrl: deps.baseUrl,
        ...(deps.fetch ? { fetch: deps.fetch } : {}),
      }),
  };
}
