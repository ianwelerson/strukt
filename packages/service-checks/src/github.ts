/**
 * The GitHub check: sign in, read a repo and your review requests, read one PR's details, files,
 * checks and review threads, make a space from a clone, open a draft PR from it and post a comment
 * review on that draft. The draft PR and its branch are closed and deleted at the end. The write
 * steps need a repo set aside for checks (STRUKT_CHECK_GITHUB_REPO), never a real project. The PR
 * read can point anywhere you can read (STRUKT_CHECK_GITHUB_PR) and changes nothing.
 */
import { git } from '@strukt/git';
import { createGitHubProvider } from '@strukt/provider-github';
import {
  SECRET_NAMES,
  type CodeHostProvider,
  type PrComment,
  type RepoInfo,
  type RepoRef,
  type SecretSource,
} from '@strukt/providers';
import {
  deleteRemoteBranch,
  emptyCommit,
  makeSpace,
  pushBranch,
  shallowClone,
  tokenEnv,
  workFolder,
  type Space,
} from './space';
import { StepSkipped, type ServiceCheck } from './run';

export interface GitHubCheckOptions {
  secrets: SecretSource;
  /** `owner/name` of a repo set aside for checks. Without it, only signing in and reading run. */
  repo?: string;
  /** The code host to check. Default: the real GitHub provider. */
  provider?: CodeHostProvider;
  /** Where to clone from and push to. Default: the repo on github.com over https. */
  remoteUrl?: string;
  apiUrl?: string;
  fetch?: typeof fetch;
  /** Closes a PR. Default: GitHub's REST API. */
  closePr?: (repo: RepoRef, number: number) => Promise<void>;
  /** Makes the branch name unique. Default: the time. */
  stamp?: string;
  /**
   * A PR to read (a link, or `owner/name#12`). Default: your first review request, else none.
   * Read only: nothing is posted to it.
   */
  pr?: string;
}

/** `owner/name#12` or a PR link on the host, as a repo and a number. */
export function parsePrTarget(
  text: string | undefined,
  host: Pick<CodeHostProvider, 'id' | 'parsePrUrl'>,
): { repo: RepoRef; number: number } | null {
  const t = text?.trim();
  if (!t) return null;
  const short = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)#(\d+)$/.exec(t);
  if (short) return { repo: { host: host.id, owner: short[1]!, name: short[2]! }, number: Number(short[3]) };
  return host.parsePrUrl?.(t) ?? null;
}

/** Line comments grouped by the comment that started them: one thread per first comment. */
export function threadsOf(comments: readonly PrComment[]): { threads: number; conversation: number } {
  const lines = comments.filter((c) => c.path);
  return {
    threads: lines.filter((c) => !c.replyTo).length,
    conversation: comments.length - lines.length,
  };
}

const NO_REPO = 'STRUKT_CHECK_GITHUB_REPO is not set.';

export function parseRepo(text: string | undefined): Omit<RepoRef, 'host'> | null {
  const m = text?.trim().match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  return m ? { owner: m[1]!, name: m[2]! } : null;
}

export function githubCheck(options: GitHubCheckOptions): ServiceCheck {
  const api = (options.apiUrl ?? 'https://api.github.com').replace(/\/$/, '');
  const doFetch = options.fetch ?? fetch;
  const gh = options.provider ?? createGitHubProvider({ secrets: options.secrets, apiUrl: api });
  const target = parseRepo(options.repo);
  const repo: RepoRef | null = target ? { host: gh.id, ...target } : null;
  const branch = `strukt-check/${
    options.stamp ??
    new Date()
      .toISOString()
      .replace(/[^0-9]/g, '')
      .slice(0, 14)
  }`;
  const token = () => options.secrets.get(SECRET_NAMES.githubToken);
  let folder: Awaited<ReturnType<typeof workFolder>> | undefined;
  let info: RepoInfo | undefined;
  let space: Space | undefined;
  let draft: { number: number; sha: string } | undefined;
  const prTarget = parsePrTarget(options.pr, gh);

  const closePr =
    options.closePr ??
    (async (r: RepoRef, number: number) => {
      const res = await doFetch(`${api}/repos/${r.owner}/${r.name}/pulls/${number}`, {
        method: 'PATCH',
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${(await token()) ?? ''}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ state: 'closed' }),
      });
      if (!res.ok) throw new Error(`GitHub answered ${res.status}.`);
    });

  return {
    id: 'github',
    name: 'GitHub',
    async ready() {
      if (options.repo && !target) return `STRUKT_CHECK_GITHUB_REPO should look like owner/name.`;
      if (options.pr && !prTarget)
        return `STRUKT_CHECK_GITHUB_PR should be a PR link or look like owner/name#12.`;
      return (await token()) ? null : 'no GitHub token in GITHUB_TOKEN, GH_TOKEN or the Keychain.';
    },
    steps: [
      {
        name: 'Connect',
        async run() {
          return `Signed in as ${(await gh.whoami()).name}.`;
        },
      },
      {
        name: 'Read data',
        async run() {
          const requests = await gh.listReviewRequests();
          if (!repo) return `${requests.length} review requests.`;
          info = await gh.repoInfo(repo);
          return `${repo.owner}/${repo.name} on ${info.defaultBranch}, ${requests.length} review requests.`;
        },
      },
      {
        name: 'Read a PR',
        async run() {
          const requests = prTarget ? [] : await gh.listReviewRequests();
          const pick =
            prTarget ?? (requests[0] ? { repo: requests[0].repo, number: requests[0].number } : null);
          if (!pick)
            throw new StepSkipped('No PR to read: set STRUKT_CHECK_GITHUB_PR or have a review request.');
          const where = `${pick.repo.owner}/${pick.repo.name}#${pick.number}`;
          const pr = await gh.prStatus(pick.repo, pick.number);
          if (pr.number !== pick.number) throw new Error(`Asked for ${where}, read PR ${pr.number}.`);
          const comments = gh.listPrComments ? await gh.listPrComments(pick.repo, pick.number) : [];
          const { threads, conversation } = threadsOf(comments);
          const failing = pr.checks.items.filter((c) => c.state === 'failing').length;
          return (
            [
              `${where} ${pr.state}${pr.draft ? ', draft' : ''}, ${pr.head} into ${pr.base}`,
              `${pr.changedFiles ?? '?'} files (+${pr.additions ?? '?'} −${pr.deletions ?? '?'})`,
              `${pr.checks.items.length} checks${failing ? `, ${failing} failing` : ''} (${pr.checks.state})`,
              `review ${pr.review}`,
              `${threads} review threads, ${conversation} comments`,
            ].join(', ') + '.'
          );
        },
      },
      {
        name: 'Make a space',
        skip: () => (repo ? null : NO_REPO),
        async run() {
          folder = await workFolder();
          const url =
            options.remoteUrl ?? info!.cloneUrl ?? `https://github.com/${repo!.owner}/${repo!.name}.git`;
          const clone = await shallowClone(url, folder.dir, info!.defaultBranch, tokenEnv(await token()));
          space = await makeSpace(clone, folder.dir, branch);
          await emptyCommit(space, 'Strukt release check');
          return `Branch ${branch}.`;
        },
      },
      {
        name: 'Open a draft PR',
        writes: true,
        skip: () => (repo ? null : NO_REPO),
        async run(ctx) {
          if (!gh.createDraftPr) throw new Error(`${gh.displayName} can’t open PRs.`);
          const env = tokenEnv(await token());
          await pushBranch(space!, env);
          ctx.onUndo(`delete branch ${branch} on GitHub`, () => deleteRemoteBranch(space!, env));
          const made = await gh.createDraftPr(repo!, {
            head: branch,
            base: info!.defaultBranch,
            title: 'Strukt release check',
            body: 'Opened by a Strukt release check. It closes itself in a moment.',
          });
          ctx.onUndo(`close draft PR ${made.number} in ${repo!.owner}/${repo!.name}`, () =>
            closePr(repo!, made.number),
          );
          if (!made.draft) throw new Error(`PR ${made.number} opened ready for review, not as a draft.`);
          const again = await gh.prForBranch(repo!, branch);
          if (again?.number !== made.number)
            throw new Error(`PR ${made.number} didn’t read back for its branch.`);
          if (!again.draft) throw new Error(`PR ${made.number} read back as ready for review.`);
          draft = {
            number: made.number,
            sha: (await git(['rev-parse', 'HEAD'], { cwd: space!.path })).trim(),
          };
          return `Draft PR ${made.number}.`;
        },
      },
      {
        name: 'Comment on the draft PR',
        writes: true,
        skip: () => (repo ? null : NO_REPO),
        async run() {
          if (!gh.postReview) throw new Error(`${gh.displayName} can’t post reviews.`);
          // Only a comment review on the check's own draft. Approving is always yours.
          const posted = await gh.postReview(repo!, draft!.number, {
            event: 'comment',
            body: 'Strukt release check: a comment review on its own draft PR.',
            commitSha: draft!.sha,
            comments: [],
          });
          return `Comment review ${posted.id} on PR ${draft!.number}.`;
        },
      },
    ],
    async dispose() {
      await folder?.remove();
    },
  };
}
