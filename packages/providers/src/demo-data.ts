/**
 * Demo mode (`STRUKT_DEMO=1`): a tracker and a code host kept in memory, filled with the work of
 * a small team building "Harbor" (a waitlist, prospects, pricing and a board). It lets the app be
 * shown and tried with Work, Code Review and PRs full, without a real account anywhere.
 *
 * The repos are local bare repos made by `pnpm demo:seed` under `<folder>/remotes/<owner>/<name>.git`;
 * the code host owns those remotes, so projects, PR checkouts and pushes work offline.
 */
import type { PrComment, PrStatus, ReviewRequest } from './code-host';
import type { FakeCodeHostOptions, FakeTrackerItem } from './fake-tracker';

export const DEMO_TRACKER_ID = 'demo-tracker';
export const DEMO_HOST_ID = 'demo-host';
export const DEMO_HOST = 'code.harbor.example';
export const DEMO_OWNER = 'harbor-labs';
/** The local bare repos the seed script makes stand in for the host's remotes. */
export const DEMO_REMOTE_MATCH =
  /\/remotes\/(?<owner>[A-Za-z0-9_.-]+)\/(?<name>[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/;

/** Space branches the seed script makes, so their PRs below are found when it opens them. */
export const DEMO_BRANCHES = {
  rateLimit: 'hbr-31-rate-limit-the-waitlist-endpoint',
  yearly: 'hbr-12-yearly-price-shown-as-monthly',
  boardFilters: 'hbr-21-board-filters-persist-in-the',
} as const;

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const ago = (now: number, ms: number) => new Date(now - ms);

/** The tracker's issues, as of `now`. */
export function demoItems(now = Date.now()): FakeTrackerItem[] {
  const c = (author: string, body: string, msAgo: number) => ({ author, body, at: ago(now, msAgo) });
  return [
    {
      key: 'HBR-30',
      title: 'Waitlist launch',
      status: 'st-progress',
      estimate: 8,
      labels: ['epic'],
      description:
        'Everything for opening the waitlist to the public on the 18th: the form, abuse protection, the export for sales and the confirmation email.',
      updatedAt: ago(now, 3 * HOUR),
    },
    {
      key: 'HBR-31',
      title: 'Rate-limit the waitlist endpoint',
      status: 'st-progress',
      estimate: 3,
      parent: 'HBR-30',
      labels: ['api', 'security'],
      description:
        'POST /waitlist takes any number of requests today. Limit it per IP (10 a minute) and per email (3 a day), answer 429 with Retry-After, and log the hits.\n\n**Done when** the limits hold under the load script and the web form shows a friendly message.',
      comments: [
        c(
          'Maya Okafor',
          'We saw 4k signups from one /24 on Tuesday. Per IP alone won’t do, add the email limit too.',
          2 * DAY,
        ),
        c('Jonas Weber', 'Redis is already there for sessions, use the same instance.', 2 * DAY - 2 * HOUR),
      ],
      updatedAt: ago(now, 40 * MIN),
    },
    {
      key: 'HBR-32',
      title: 'Waitlist export as CSV',
      status: 'st-todo',
      estimate: 5,
      parent: 'HBR-30',
      blockedBy: ['HBR-31'],
      labels: ['api'],
      description:
        'Sales wants the waitlist in their CRM weekly. Add GET /waitlist/export.csv behind the admin role, streaming, with name, email, company, source and signup date.',
      updatedAt: ago(now, 1 * DAY),
    },
    {
      key: 'HBR-33',
      title: 'Confirmation email after joining the waitlist',
      status: 'st-review',
      estimate: 2,
      parent: 'HBR-30',
      labels: ['api', 'email'],
      description: 'Send a confirmation with the position in line. Use the existing mailer template system.',
      comments: [
        c('Priya Raman', 'Copy is in the doc, the subject is “You’re on the Harbor waitlist”.', 3 * DAY),
      ],
      updatedAt: ago(now, 5 * HOUR),
    },
    {
      key: 'HBR-12',
      title: 'Yearly price shown as monthly',
      status: 'st-progress',
      estimate: 2,
      labels: ['web', 'bug', 'pricing'],
      description:
        'On /pricing, switching to Yearly shows $290 with “/month” under it. It should show $24.17/month billed yearly, or $290/year.\n\nRepro: open /pricing, pick Yearly, look at the Team plan.',
      comments: [
        c('Lena Martins', 'Two customers asked support about this yesterday.', 1 * DAY),
        c('you', 'The formatter ignores the interval. Fix in money.ts, adding tests for both.', 20 * HOUR),
      ],
      updatedAt: ago(now, 2 * HOUR),
    },
    {
      key: 'HBR-18',
      title: 'Empty state for the prospects list',
      status: 'st-todo',
      estimate: 3,
      labels: ['web', 'design'],
      description:
        'A new workspace shows an empty table with headers only. Show the illustration from the design file, one line of copy and an “Import prospects” button.',
      updatedAt: ago(now, 2 * DAY),
    },
    {
      key: 'HBR-21',
      title: 'Board filters persist in the URL',
      status: 'st-progress',
      estimate: 3,
      labels: ['web', 'board'],
      description:
        'Filters on the board (owner, stage, tag) reset on reload. Keep them in the query string so a filtered board can be shared.',
      updatedAt: ago(now, 6 * HOUR),
    },
    {
      key: 'HBR-22',
      title: 'Drag cards between columns on touch screens',
      status: 'st-backlog',
      estimate: 5,
      labels: ['web', 'board'],
      updatedAt: ago(now, 9 * DAY),
    },
    {
      key: 'HBR-25',
      title: 'Export the board as an image',
      status: 'st-todo',
      estimate: 2,
      labels: ['web', 'board'],
      blockedBy: ['HBR-21'],
      description: 'A PNG of the current board view, with the filters applied, for weekly updates.',
      updatedAt: ago(now, 4 * DAY),
    },
    {
      key: 'HBR-27',
      title: 'Prospect detail page loads slowly with many notes',
      status: 'st-todo',
      estimate: 3,
      labels: ['api', 'performance'],
      description:
        'A prospect with 400 notes takes 3.8s. The notes query has no index on prospect_id and loads every note at once. Paginate (50) and add the index.',
      comments: [c('Jonas Weber', 'p95 for GET /prospects/:id went from 310ms to 2.9s this month.', 3 * DAY)],
      updatedAt: ago(now, 3 * DAY),
    },
    {
      key: 'HBR-28',
      title: 'Annual plan discount badge on pricing cards',
      status: 'st-todo',
      estimate: 1,
      labels: ['web', 'pricing'],
      blockedBy: ['HBR-12'],
      updatedAt: ago(now, 2 * DAY),
    },
    {
      key: 'HBR-35',
      title: 'Docs: getting started with the board',
      status: 'st-todo',
      estimate: 2,
      labels: ['docs'],
      description: 'A guide with screenshots: create a board, add stages, invite the team, filter.',
      updatedAt: ago(now, 5 * DAY),
    },
    {
      key: 'HBR-36',
      title: 'Docs: API reference for /prospects',
      status: 'st-backlog',
      estimate: 3,
      labels: ['docs', 'api'],
      updatedAt: ago(now, 12 * DAY),
    },
    {
      key: 'HBR-9',
      title: 'Session cookie not marked SameSite',
      status: 'st-done',
      estimate: 1,
      labels: ['api', 'security'],
      updatedAt: ago(now, 2 * DAY),
    },
    {
      key: 'HBR-14',
      title: 'Prospects search ignores accents',
      status: 'st-done',
      estimate: 2,
      labels: ['api'],
      updatedAt: ago(now, 4 * DAY),
    },
    {
      key: 'HBR-16',
      title: 'Invite teammates from the board',
      status: 'st-review',
      estimate: 3,
      labels: ['web', 'board'],
      updatedAt: ago(now, 1 * DAY),
    },
    {
      key: 'HBR-40',
      title: 'Typo in the invite email',
      status: 'st-done',
      estimate: 1,
      labels: ['email'],
      updatedAt: ago(now, 6 * DAY),
    },
    {
      key: 'HBR-41',
      title: 'Dark mode for the marketing pages',
      status: 'st-backlog',
      labels: ['web', 'design'],
      unassigned: true,
      updatedAt: ago(now, 15 * DAY),
    },
  ];
}

type DemoPr = PrStatus & { repo: string; comments?: PrComment[] };

const url = (repo: string, n: number) => `https://${DEMO_HOST}/${repo}/pull/${n}`;
const harbor = `${DEMO_OWNER}/harbor`;
const docs = `${DEMO_OWNER}/harbor-docs`;

/**
 * PRs on the host. Numbers 41 to 48 are other people's, waiting for your review; the seed script
 * pushes their heads to `refs/pull/<n>/head` so a review can check them out. 50 to 52 are your
 * own, found by the demo spaces' branches when the seed opens their PRs.
 */
export function demoPrs(now = Date.now()): DemoPr[] {
  const comment = (
    id: string,
    author: string,
    body: string,
    msAgo: number,
    extra: Partial<PrComment> = {},
  ) => ({
    id,
    author,
    bot: author.endsWith('[bot]'),
    body,
    createdAt: ago(now, msAgo),
    ...extra,
  });
  const passing = (names: string[]) => ({
    state: 'passing' as const,
    items: names.map((name) => ({ name, state: 'passing' as const })),
  });
  return [
    {
      repo: harbor,
      number: 41,
      url: url(harbor, 41),
      title: 'Stream the prospects export instead of building it in memory',
      state: 'open',
      draft: false,
      head: 'jonas/stream-prospects-export',
      base: 'main',
      checks: passing(['lint', 'typecheck', 'test (api)', 'test (web)']),
      review: 'review_required',
      mergeable: true,
      behindBy: 0,
      author: 'jonas-weber',
      additions: 142,
      deletions: 61,
      changedFiles: 4,
      body: 'Exports over 50k rows ran the API out of memory. This streams rows from the cursor straight into the response.\n\n**How to test**\n1. Seed 100k prospects with `pnpm seed:big`\n2. GET /prospects/export.csv and watch memory stay flat',
      reviewers: [{ login: 'you', state: 'review_required' }],
      comments: [
        comment('c41-1', 'harbor-ci[bot]', 'Preview ready: https://pr-41.preview.harbor.example', 3 * HOUR),
      ],
    },
    {
      repo: harbor,
      number: 42,
      url: url(harbor, 42),
      title: 'Pricing: show yearly savings on the Team plan',
      state: 'open',
      draft: false,
      head: 'lena/pricing-yearly-savings',
      base: 'main',
      checks: {
        state: 'failing',
        items: [
          { name: 'lint', state: 'passing' },
          { name: 'typecheck', state: 'passing' },
          { name: 'test (web)', state: 'failing', url: `https://${DEMO_HOST}/${harbor}/actions/runs/9921` },
          { name: 'visual', state: 'passing' },
        ],
      },
      review: 'changes_requested',
      mergeable: true,
      behindBy: 3,
      author: 'lena-martins',
      additions: 58,
      deletions: 12,
      changedFiles: 3,
      body: 'Adds “Save 17%” under the yearly price. Copy approved by Priya.',
      reviewers: [
        { login: 'maya-okafor', state: 'changes_requested' },
        { login: 'you', state: 'review_required' },
      ],
      comments: [
        comment(
          'c42-1',
          'maya-okafor',
          'The percentage should come from the plan, not be hard-coded.',
          5 * HOUR,
          {
            path: 'apps/web/src/pricing.tsx',
            line: 31,
            side: 'new',
          },
        ),
        comment('c42-2', 'lena-martins', 'Good catch, moving it to the plan config.', 4 * HOUR, {
          replyTo: 'c42-1',
        }),
      ],
    },
    {
      repo: harbor,
      number: 43,
      url: url(harbor, 43),
      title: 'Index notes by prospect and paginate the notes list',
      state: 'open',
      draft: false,
      head: 'jonas/notes-pagination',
      base: 'main',
      checks: passing(['lint', 'typecheck', 'test (api)', 'migrations']),
      review: 'approved',
      mergeable: true,
      behindBy: 0,
      author: 'jonas-weber',
      additions: 96,
      deletions: 34,
      changedFiles: 5,
      body: 'Fixes HBR-27. Adds the index in a migration and pages notes 50 at a time. p95 back to 280ms on the staging copy.',
      reviewers: [
        { login: 'maya-okafor', state: 'approved' },
        { login: 'you', state: 'review_required' },
      ],
    },
    {
      repo: harbor,
      number: 44,
      url: url(harbor, 44),
      title: 'Board: keyboard shortcuts for moving cards',
      state: 'open',
      draft: true,
      head: 'tomasz/board-shortcuts',
      base: 'main',
      checks: {
        state: 'pending',
        items: [
          { name: 'lint', state: 'passing' },
          { name: 'test (web)', state: 'pending' },
        ],
      },
      review: 'none',
      mergeable: null,
      behindBy: 0,
      author: 'tomasz-kowalski',
      additions: 210,
      deletions: 18,
      changedFiles: 6,
      body: 'Still a draft: J and K move between cards, Shift with arrows moves a card. Early feedback welcome.',
      reviewers: [{ login: 'you', state: 'review_required' }],
    },
    {
      repo: harbor,
      number: 45,
      url: url(harbor, 45),
      title: 'Bump the HTTP framework to 5.2',
      state: 'open',
      draft: false,
      head: 'deps/http-framework-5.2',
      base: 'main',
      checks: passing(['lint', 'typecheck', 'test (api)', 'test (web)']),
      review: 'review_required',
      mergeable: true,
      behindBy: 1,
      author: 'deps-bot[bot]',
      additions: 9,
      deletions: 9,
      changedFiles: 2,
      body: 'Bumps the server framework from 5.1.3 to 5.2.0. Release notes: faster routing, no breaking changes.',
      reviewers: [{ login: 'you', state: 'review_required' }],
    },
    {
      repo: harbor,
      number: 46,
      url: url(harbor, 46),
      title: 'Send the waitlist confirmation email',
      state: 'open',
      draft: false,
      head: 'priya/waitlist-confirmation',
      base: 'main',
      checks: passing(['lint', 'typecheck', 'test (api)']),
      review: 'review_required',
      mergeable: true,
      behindBy: 0,
      author: 'priya-raman',
      additions: 77,
      deletions: 4,
      changedFiles: 4,
      body: 'Fixes HBR-33. Sends “You’re on the Harbor waitlist” with the position in line.',
      reviewers: [{ login: 'you', state: 'review_required' }],
    },
    {
      repo: docs,
      number: 12,
      url: url(docs, 12),
      title: 'Getting started: invite your team',
      state: 'open',
      draft: false,
      head: 'maya/invite-guide',
      base: 'main',
      checks: passing(['links', 'build']),
      review: 'review_required',
      mergeable: true,
      behindBy: 0,
      author: 'maya-okafor',
      additions: 64,
      deletions: 2,
      changedFiles: 2,
      body: 'A short page on inviting teammates, linked from the board guide.',
      reviewers: [{ login: 'you', state: 'review_required' }],
    },
    // Yours: the demo spaces' branches.
    {
      repo: harbor,
      number: 50,
      url: url(harbor, 50),
      title: 'Rate-limit the waitlist endpoint',
      state: 'open',
      draft: true,
      head: DEMO_BRANCHES.rateLimit,
      base: 'main',
      checks: {
        state: 'failing',
        items: [
          { name: 'lint', state: 'passing' },
          { name: 'typecheck', state: 'passing' },
          { name: 'test (api)', state: 'failing', url: `https://${DEMO_HOST}/${harbor}/actions/runs/9930` },
        ],
      },
      review: 'none',
      mergeable: true,
      behindBy: 2,
      author: 'you',
      additions: 88,
      deletions: 6,
      changedFiles: 3,
      body: 'Fixes HBR-31. 10 a minute per IP and 3 a day per email, with Retry-After.',
      reviewers: [],
      comments: [
        comment(
          'c50-1',
          'harbor-ci[bot]',
          'test (api) failed: waitlist.test.ts › returns 429 after 10 requests',
          30 * MIN,
        ),
      ],
    },
    {
      repo: harbor,
      number: 51,
      url: url(harbor, 51),
      title: 'Show yearly prices per month on the pricing page',
      state: 'open',
      draft: false,
      head: DEMO_BRANCHES.yearly,
      base: 'main',
      checks: passing(['lint', 'typecheck', 'test (web)', 'visual']),
      review: 'changes_requested',
      mergeable: true,
      behindBy: 0,
      author: 'you',
      additions: 41,
      deletions: 9,
      changedFiles: 2,
      body: 'Fixes HBR-12. The formatter now takes the billing interval.',
      reviewers: [
        { login: 'lena-martins', state: 'changes_requested' },
        { login: 'maya-okafor', state: 'approved' },
      ],
      comments: [
        comment('c51-1', 'lena-martins', 'Round to two decimals here, $24.1666 shows on Safari.', 2 * HOUR, {
          path: 'apps/web/src/money.ts',
          line: 12,
          side: 'new',
        }),
        comment('c51-2', 'maya-okafor', 'Looks good to me once Lena’s comment is in.', 90 * MIN),
      ],
    },
    {
      repo: harbor,
      number: 52,
      url: url(harbor, 52),
      title: 'Keep board filters in the URL',
      state: 'open',
      draft: false,
      head: DEMO_BRANCHES.boardFilters,
      base: 'main',
      checks: passing(['lint', 'typecheck', 'test (web)']),
      review: 'approved',
      mergeable: true,
      behindBy: 0,
      author: 'you',
      additions: 63,
      deletions: 14,
      changedFiles: 3,
      body: 'Fixes HBR-21. Owner, stage and tag filters live in the query string.',
      reviewers: [{ login: 'tomasz-kowalski', state: 'approved' }],
    },
  ];
}

/** The PRs waiting for your review: everyone else's open ones. */
export function demoReviewRequests(now = Date.now()): ReviewRequest[] {
  const updated: Record<number, number> = {
    41: 3 * HOUR,
    42: 4 * HOUR,
    43: 26 * HOUR,
    44: 50 * MIN,
    45: 2 * DAY,
    46: 6 * HOUR,
    12: 9 * HOUR,
  };
  return demoPrs(now)
    .filter((p) => p.author !== 'you')
    .map((p) => {
      const [owner, name] = p.repo.split('/') as [string, string];
      return {
        repo: { host: DEMO_HOST_ID, owner, name },
        number: p.number,
        url: p.url,
        title: p.title,
        author: p.author!,
        draft: p.draft,
        ...(p.additions !== undefined ? { additions: p.additions } : {}),
        ...(p.deletions !== undefined ? { deletions: p.deletions } : {}),
        head: p.head,
        base: p.base,
        updatedAt: ago(now, updated[p.number] ?? HOUR),
      };
    });
}

export function demoCodeHostOptions(now = Date.now()): FakeCodeHostOptions {
  return {
    id: DEMO_HOST_ID,
    displayName: 'Code host (demo)',
    host: DEMO_HOST,
    account: 'you',
    prs: demoPrs(now),
    reviewRequests: demoReviewRequests(now),
    previews: true,
    remoteMatch: DEMO_REMOTE_MATCH,
  };
}

/**
 * What the demo's scripted agent answers, so a conversation reads like real work instead of an
 * echo. Matched on the message's words; anything else gets a plain working answer.
 */
/** A demo reply about one piece of work, or null when the text names none. */
function topicReply(t: string): string | null {
  if (/rate.?limit|429|waitlist/.test(t))
    return [
      'I added a sliding-window limiter in `apps/api/src/limits.ts` and used it in `POST /waitlist`:',
      '',
      '- 10 requests a minute per IP, 3 a day per email',
      '- answers **429** with `Retry-After` in seconds',
      '- each hit is logged with the IP hashed',
      '',
      'The tests in `waitlist.test.ts` cover both limits. One still fails: the first request is counted twice because the middleware runs before and after the body parser. I will move it after the parser next.',
    ].join('\n');
  if (/price|pricing|yearly|monthly|money/.test(t))
    return [
      '`formatPrice` ignored the billing interval, so the yearly total was shown with “/month”.',
      '',
      'It now takes the interval and divides yearly prices by 12, rounded to two decimals: **$24.17/month, billed $290 yearly**. I added tests for both intervals and for currencies without decimals.',
    ].join('\n');
  if (/board|filter|url|query|drag|column/.test(t))
    return 'Board filters (owner, stage and tag) now live in the query string through a small `useBoardFilters` hook. Reloading keeps them, and a copied link opens the same filtered board. Clearing the filters cleans the URL.';
  if (/empty|prospects/.test(t))
    return 'The prospects table now shows an empty state when a workspace has none: the illustration, “No prospects yet. Import a CSV or add your first one.”, and an **Import prospects** button that opens the import dialog. The table header is hidden until there are rows.';
  if (/memory|governor/.test(t))
    return 'The governor now samples free memory every 2 seconds and pauses the heaviest process group when free memory drops under the tight line. Resuming waits until memory is back above it for 30 seconds, so it doesn’t flap.';
  if (/dashboard|deploy|error|incident/.test(t))
    return 'Production looks healthy: 23 deploys this week (2 failed, both rolled back), API error rate 0.42% (down from 0.61%), p95 at 312 ms. Email delivery is degraded since about 3 hours ago. The provider has an open incident.';
  if (/docs?|guide|skills/.test(t))
    return 'I drafted `docs/guides/board.md`: create a board, add stages, invite the team, filter. Screenshots go in `public/guides/board/`; I left placeholders where they belong.';
  if (/test|fail|check/.test(t))
    return 'The failing check is `test (api)`: `waitlist.test.ts › returns 429 after 10 requests` gets the 429 on the 10th request instead of the 11th. The limiter runs twice per request. Moving it after the body parser fixes it. All other checks pass.';
  return null;
}

/**
 * The demo agent's answer. `space` is what the session knows about its space (its brief and
 * folder): a message that names no work gets the answer about that space's work, so each space
 * answers about its own task. Without one (Home), a status question gets the overview.
 */
export function demoReply(said: string, space?: string): string {
  const t = said.toLowerCase();
  if (!space && /needs? me|today|what.*(next|first)|status/.test(t))
    return [
      'Here is where things stand:',
      '',
      '- **PR #50, Rate-limit the waitlist endpoint**: `test (api)` fails on the 429 test. The limiter counts the first request twice. I can fix it in the space.',
      '- **PR #51, Yearly price shown as monthly**: Lena asked to round to two decimals. A one-line change in `money.ts`.',
      '- **7 PRs wait for your review.** #43 (notes pagination) is approved by Maya and green, so it is the quickest.',
      '- **Up next** has 3 briefs. The waitlist export starts once the rate limit is ready for review.',
      '',
      'Want me to fix the failing test in the rate-limit space first?',
    ].join('\n');
  const fromMessage = topicReply(t);
  if (fromMessage) return fromMessage;
  const fromSpace = space ? topicReply(space.toLowerCase()) : null;
  if (fromSpace) return fromSpace;
  return `I looked into it. ${said.length > 4 ? `For “${said.slice(0, 90)}”, ` : ''}the change touches two files; I made it, ran the tests (all pass) and left a note in the space for anything you should check by hand.`;
}
