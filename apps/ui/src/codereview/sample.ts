/**
 * The mock's Code Review, for the plain-browser preview (no engine): three PRs waiting, one
 * reviewed with findings, a file with a thread and your draft comments.
 */
import type { ChatMessage, ReviewDetail, ReviewFile, ReviewList, ReviewSummary, Thread } from './types';

const now = Date.now();
const H = 3_600_000;

const item = (x: Partial<ReviewSummary> & Pick<ReviewSummary, 'id' | 'number' | 'title'>): ReviewSummary => ({
  provider: 'github',
  hostName: 'GitHub',
  repo: 'harbor/harbor',
  url: `https://github.com/harbor/harbor/pull/${x.number}`,
  author: 'lena-m',
  isDraft: false,
  state: 'open',
  head: 'feat/waitlist-export',
  base: 'main',
  headSha: 'a1b2c3d',
  additions: 214,
  deletions: 12,
  changedFiles: 6,
  checks: 'passing',
  projectId: null,
  source: 'requested',
  requested: true,
  hidden: false,
  updatedAt: now - 3 * H,
  verdict: { label: 'Not reviewed', tone: 'none', from: null },
  reviewing: false,
  checkoutState: 'ready',
  ...x,
});

const ITEMS: ReviewSummary[] = [
  item({
    id: 'r91',
    number: 91,
    title: 'Waitlist CSV export endpoint',
    verdict: { label: 'Request changes', tone: 'warn', from: 'full' },
  }),
  item({
    id: 'r93',
    number: 93,
    title: 'Column WIP limits',
    author: 'tomasz-k',
    head: 'board/wip-limits',
    additions: 88,
    deletions: 20,
    changedFiles: 4,
    updatedAt: now - 26 * H,
    verdict: { label: 'Looks good', tone: 'ok', from: 'pre' },
  }),
  item({
    id: 'r90',
    number: 90,
    title: 'Bump turbo to 2.12',
    author: 'renovate[bot]',
    head: 'renovate/turbo-2.x',
    additions: 3,
    deletions: 3,
    changedFiles: 2,
    checks: 'failing',
    updatedAt: now - 50 * H,
  }),
];

/** The one PR you hid, behind Show 1 hidden. */
const HIDDEN: ReviewSummary[] = [
  item({
    id: 'r88',
    number: 88,
    title: 'Try a new lint preset',
    author: 'sam-o',
    head: 'chore/lint-preset',
    additions: 40,
    deletions: 52,
    changedFiles: 9,
    hidden: true,
    updatedAt: now - 72 * H,
  }),
];

const FINDINGS = [
  {
    id: 'F1',
    title: 'Loads every waitlist row into memory',
    file: 'apps/api/src/routes/waitlist-export.ts',
    line: 42,
    severity: 'high' as const,
    detail: 'With 80k rows this allocates about 60 MB per request. Stream rows with a cursor.',
    state: 'open' as const,
  },
  {
    id: 'F2',
    title: "Export isn't limited to admins",
    file: 'apps/api/src/routes/waitlist-export.ts',
    line: 18,
    severity: 'high' as const,
    detail:
      "Uses requireUser, but other admin routes use requireRole('admin'). Any signed-in user can download emails.",
    state: 'open' as const,
  },
  {
    id: 'F3',
    title: 'No test for an empty waitlist',
    file: 'apps/api/test/waitlist-export.test.ts',
    severity: 'low' as const,
    detail: 'Should return only the header row.',
    state: 'open' as const,
  },
];

const detailOf = (s: ReviewSummary): ReviewDetail => ({
  ...s,
  checkout: {
    state: 'ready',
    path: '/reviews/91',
    bytes: 180 * 1048576,
    sha: s.headSha,
    stale: false,
    error: null,
  },
  report:
    s.id === 'r91'
      ? {
          id: 'crr1',
          kind: 'full',
          sha: s.headSha,
          status: 'done',
          verdict: 'request_changes',
          headline: 'Works, but two things should change before merge.',
          summary: "The export loads the whole waitlist into memory and isn't limited to admins.",
          holds: [
            'CSV quoting uses the shared helper, including commas and quotes',
            'Route registered the same way as the others',
            'Types are strict end to end',
          ],
          findings: FINDINGS,
          nits: ['exportCsv could be exportWaitlistCsv', 'README example uses an old port'],
          verified: ['turbo test --filter=api in the checkout: 42 passed', 'Read middleware/auth.ts'],
          provider: 'claude',
          model: 'Opus 5.5',
          error: null,
          startedAt: now - 3 * 60_000,
          endedAt: now - 2 * 60_000,
          label: 'Request changes',
          tone: 'warn',
        }
      : null,
  preReview:
    s.id === 'r93'
      ? {
          id: 'crr2',
          kind: 'pre',
          sha: s.headSha,
          status: 'done',
          verdict: 'approve',
          headline: 'A small, contained change.',
          summary: '',
          holds: [],
          findings: [],
          nits: [],
          verified: [],
          provider: 'small',
          model: 'Haiku 5.5',
          error: null,
          startedAt: now - H,
          endedAt: now - H,
          label: 'Looks good',
          tone: 'ok',
        }
      : null,
  draft:
    s.id === 'r91'
      ? {
          event: 'request_changes',
          body: 'Thanks, this is close. Two things before merge: the export should stream rows instead of loading the whole table (F1), and it should be limited to admins like the other admin routes (F2).',
          comments: [
            {
              id: 'c_f1',
              path: 'apps/api/src/routes/waitlist-export.ts',
              line: 42,
              side: 'new',
              body: 'This loads the whole table. Could we stream with a cursor and write rows as we go?',
              findingId: 'F1',
              include: true,
            },
            {
              id: 'c_f2',
              path: 'apps/api/src/routes/waitlist-export.ts',
              line: 18,
              side: 'new',
              body: "The endpoint is still callable by any signed-in user. Could this use requireRole('admin')?",
              findingId: 'F2',
              include: true,
            },
          ],
          reportId: 'crr1',
          editedAt: now,
        }
      : null,
  posted: null,
  allowTests: false,
  testsAllowed: true,
  can: { post: true, images: false, threads: true },
});

const FILES: ReviewFile[] = [
  { path: 'apps/api/src/routes/waitlist-export.ts', status: 'added', added: 96, deleted: 0, viewed: false },
  { path: 'apps/api/src/routes/index.ts', status: 'modified', added: 2, deleted: 0, viewed: false },
  { path: 'apps/api/test/waitlist-export.test.ts', status: 'added', added: 71, deleted: 0, viewed: false },
  { path: 'packages/core/src/csv.ts', status: 'modified', added: 31, deleted: 8, viewed: true },
  { path: 'packages/core/src/csv.test.ts', status: 'modified', added: 12, deleted: 4, viewed: false },
  { path: 'apps/api/README.md', status: 'modified', added: 2, deleted: 0, viewed: false },
];

const DIFF = `@@ -16,1 +16,6 @@
 import { requireUser } from "../middleware/auth"
+export const waitlistExport = route.get("/waitlist/export")
+  .use(requireUser)
+  .handler(async ({ db }) => {
+    const rows = await db.select().from(waitlist)
+    return csvResponse(toCsv(rows, ["email", "createdAt"]))
+  })
`;

const THREADS: Thread[] = [
  {
    id: 't1',
    path: 'apps/api/src/routes/waitlist-export.ts',
    line: 18,
    side: 'new',
    comments: [
      {
        id: 'm1',
        author: 'lena-m',
        bot: false,
        body: 'Admins only see this button in the UI, so I kept the check simple.',
        createdAt: now - 2 * H,
      },
    ],
  },
];

const MESSAGES: ChatMessage[] = [
  {
    id: 'q1',
    role: 'user',
    text: "Is the admin check missing, or is it done in a middleware I don't see?",
    quote: null,
    at: now - 60_000,
  },
  {
    id: 'a1',
    role: 'assistant',
    text: "It's missing. The route only uses requireUser. The other admin routes chain requireRole('admin') from middleware/auth.ts:12, and nothing upstream adds a role check for /waitlist.",
    quote: null,
    at: now - 30_000,
  },
];

/** Answers the reads Code Review makes, from the mock's data. */
export function sampleRead(path: string, input: unknown): unknown {
  const id = (input as { codeReviewId?: string } | undefined)?.codeReviewId;
  const s = [...ITEMS, ...HIDDEN].find((x) => x.id === id) ?? ITEMS[0]!;
  switch (path) {
    case 'codeReview.list': {
      const list: ReviewList = {
        items: (input as { hidden?: boolean } | undefined)?.hidden ? HIDDEN : ITEMS,
        hiddenCount: HIDDEN.length,
        hosts: [
          {
            provider: 'github',
            displayName: 'GitHub',
            syncedAt: now - 60_000,
            error: null,
            count: 3,
            on: true,
          },
        ],
      };
      return list;
    }
    case 'codeReview.get':
      return detailOf(s);
    case 'codeReview.files':
      return FILES;
    case 'codeReview.fileDiff':
      return { path: FILES[0]!.path, diff: DIFF, sha: s.headSha };
    case 'codeReview.threads':
      return { threads: THREADS, conversation: [] };
    case 'codeReview.messages':
      return { messages: MESSAGES, answering: false };
    default:
      return null;
  }
}
