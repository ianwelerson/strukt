/**
 * GitHub mentions for the people inbox (D36.18): notifications where you were mentioned or asked
 * for, read only. Replies aren't sent from here: a GitHub reply is a comment, written on GitHub.
 */
import { requestJson, SECRET_NAMES, type Fetch, type SecretSource } from '@strukt/providers';
import { explainGitHub } from './provider';

export interface GitHubMention {
  id: string;
  kind: 'mention';
  author: string;
  text: string;
  url?: string;
  at: number;
}

interface GhNotification {
  id: string;
  reason: string;
  updated_at: string;
  subject: { title: string; url: string | null; type: string };
  repository: { full_name: string; html_url: string };
}

const REASONS = new Set(['mention', 'team_mention', 'review_requested', 'assign']);

/** The API link of an issue or PR, as its page on GitHub. */
function htmlOf(apiUrl: string | null, repoHtml: string): string | undefined {
  if (!apiUrl) return repoHtml;
  const m = /\/repos\/[^/]+\/[^/]+\/(issues|pulls)\/(\d+)$/.exec(apiUrl);
  if (!m) return repoHtml;
  return `${repoHtml}/${m[1] === 'pulls' ? 'pull' : 'issues'}/${m[2]}`;
}

export function createGitHubMentions(options: { secrets: SecretSource; fetch?: Fetch; apiUrl?: string }) {
  const api = (options.apiUrl ?? 'https://api.github.com').replace(/\/$/, '');
  return {
    id: 'github',
    displayName: 'GitHub',
    async list(since: number): Promise<GitHubMention[]> {
      const token = await options.secrets.get(SECRET_NAMES.githubToken);
      if (!token) return [];
      const { data } = await requestJson<GhNotification[]>({
        ...(options.fetch ? { fetch: options.fetch } : {}),
        service: 'GitHub',
        url: `${api}/notifications?participating=true&all=false&per_page=50&since=${new Date(since).toISOString()}`,
        method: 'GET',
        explain: explainGitHub,
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${token}`,
          'x-github-api-version': '2022-11-28',
        },
      });
      return (Array.isArray(data) ? data : [])
        .filter((n) => REASONS.has(n.reason))
        .slice(0, 50)
        .map((n) => {
          const url = htmlOf(n.subject.url, n.repository.html_url);
          return {
            id: n.id,
            kind: 'mention' as const,
            author: n.repository.full_name,
            text: `${n.reason === 'review_requested' ? 'Review requested' : 'Mentioned'}: ${n.subject.title}`.slice(
              0,
              1000,
            ),
            ...(url ? { url } : {}),
            at: Date.parse(n.updated_at) || Date.now(),
          };
        });
    },
  };
}
