import {
  AddByLinkInput,
  AddDraftCommentInput,
  AllowTestsInput,
  AskReviewInput,
  AttachImageInput,
  CodeReviewIdInput,
  DraftCommentIdInput,
  ListCodeReviewsInput,
  MarkViewedInput,
  PostReviewInput,
  ReviewFileInput,
  SaveDraftInput,
  SyncReviewsInput,
  UpdateDraftCommentInput,
} from '@strukt/core';
import { z } from 'zod';
import { procedure, router } from './trpc';

/** The settings Settings › Code Review changes from the app window. */
const REVIEW_SETTING_KEYS = [
  'review.sync',
  'review.syncOff',
  'review.preReview',
  'review.model',
  'review.effort',
  'review.runTests',
  'review.prompt',
] as const;
export const SetReviewSettingInput = z
  .object({ key: z.enum(REVIEW_SETTING_KEYS), value: z.unknown() })
  .strict();

/** Code Review: PRs waiting for you, their checkouts, AI reports, files, chat and posting. */
export const codeReviewRouter = router({
  list: procedure
    .meta({
      tier: 'read',
      title: 'List PRs waiting for review',
      description: 'Lists the PRs waiting for your review on every connected code host, or the ones you hid.',
      ui: 'reviews',
      cli: 'code-review list',
    })
    .input(ListCodeReviewsInput)
    .query(({ ctx, input }) => ctx.core.codeReview.list(input)),
  get: procedure
    .meta({
      tier: 'read',
      title: 'Show a PR to review',
      description:
        "Shows a PR waiting for you: its checkout, the AI's report, your draft and what you posted.",
      ui: 'reviews',
      cli: 'code-review show',
    })
    .input(CodeReviewIdInput)
    .query(({ ctx, input }) => ctx.core.codeReview.get(input)),
  sync: procedure
    .meta({
      tier: 'confirm',
      title: 'Check for review requests',
      description: 'Reads the pull requests that wait for your review, from each code host you connect now.',
      ui: 'reviews',
      cli: 'code-review sync',
    })
    .input(SyncReviewsInput)
    .mutation(({ ctx, input }) => ctx.core.codeReview.sync(input, true)),
  addByLink: procedure
    .meta({
      tier: 'confirm',
      title: 'Review a PR by link',
      description: "Adds an open PR to Code Review from its link, even when you weren't asked to review it.",
      ui: 'reviews',
      cli: 'code-review add',
    })
    .input(AddByLinkInput)
    .mutation(({ ctx, input }) => ctx.core.codeReview.addByLink(input)),
  hide: procedure
    .meta({
      tier: 'confirm',
      title: 'Hide a PR',
      description: 'Hides a PR from Code Review and removes its checkout.',
      ui: 'reviews',
      cli: 'code-review hide',
    })
    .input(CodeReviewIdInput)
    .mutation(({ ctx, input }) => ctx.core.codeReview.hide(input)),
  unhide: procedure
    .meta({
      tier: 'confirm',
      title: 'Show a hidden PR',
      description: 'Puts a PR you hid back in the Code Review list.',
      ui: 'reviews',
      cli: 'code-review unhide',
    })
    .input(CodeReviewIdInput)
    .mutation(({ ctx, input }) => ctx.core.codeReview.unhide(input)),
  checkout: procedure
    .meta({
      tier: 'confirm',
      title: 'Check out a PR',
      description:
        "Makes or updates the PR's own detached worktree at its head, from your clone of the repo.",
      ui: 'reviews',
      cli: 'code-review checkout',
    })
    .input(CodeReviewIdInput)
    .mutation(({ ctx, input }) => ctx.core.codeReview.checkout(input)),
  removeCheckout: procedure
    .meta({
      tier: 'confirm',
      title: 'Remove a PR checkout',
      description: "Removes the PR's checkout folder. The review and your draft are kept.",
      ui: 'reviews',
      cli: 'code-review remove-checkout',
    })
    .input(CodeReviewIdInput)
    .mutation(({ ctx, input }) => ctx.core.codeReview.removeCheckout(input)),
  review: procedure
    .meta({
      tier: 'confirm',
      title: 'Review a PR with AI',
      description:
        'Starts a read-only AI review in the checkout: an overall call, numbered findings, small notes and what it checked.',
      ui: 'reviews',
      cli: 'code-review review',
    })
    .input(CodeReviewIdInput)
    .mutation(({ ctx, input }) => ctx.core.codeReview.review(input)),
  preReview: procedure
    .meta({
      tier: 'confirm',
      title: 'Pre-review a PR',
      description: 'Gives a quick verdict on the diff. Nothing is posted.',
      ui: 'reviews',
      cli: 'code-review pre-review',
    })
    .input(CodeReviewIdInput)
    .mutation(({ ctx, input }) => ctx.core.codeReview.preReview(input)),
  reports: procedure
    .meta({
      tier: 'read',
      title: 'List AI reports on a PR',
      description: "Lists a PR's AI reviews and pre-reviews, newest first.",
      ui: 'reviews',
      cli: 'code-review reports',
    })
    .input(CodeReviewIdInput)
    .query(({ ctx, input }) => ctx.core.codeReview.reports(input)),
  files: procedure
    .meta({
      tier: 'read',
      title: 'List the files a PR changes',
      description:
        'Lists the files the PR changes, with lines added and removed and whether you viewed them.',
      ui: 'reviews/files',
      cli: 'code-review files',
    })
    .input(CodeReviewIdInput)
    .query(({ ctx, input }) => ctx.core.codeReview.files(input)),
  fileDiff: procedure
    .meta({
      tier: 'read',
      title: "Show a file's diff",
      description: "Shows one file's diff between the PR's base and its head.",
      ui: 'reviews/files',
      cli: 'code-review diff',
    })
    .input(ReviewFileInput)
    .query(({ ctx, input }) => ctx.core.codeReview.fileDiff(input)),
  threads: procedure
    .meta({
      tier: 'read',
      title: 'Show comment threads',
      description: "Shows the PR's comment threads on lines, and its conversation, from the code host.",
      ui: 'reviews/files',
      cli: 'code-review threads',
    })
    .input(CodeReviewIdInput)
    .query(({ ctx, input }) => ctx.core.codeReview.threads(input)),
  markViewed: procedure
    .meta({
      tier: 'confirm',
      title: 'Mark a file viewed',
      description: 'Marks a file as viewed at the PR head, or not viewed.',
      ui: 'reviews/files',
      cli: 'code-review viewed',
    })
    .input(MarkViewedInput)
    .mutation(({ ctx, input }) => ctx.core.codeReview.markViewed(input)),
  saveDraft: procedure
    .meta({
      tier: 'confirm',
      title: 'Edit the draft review',
      description: "Changes your draft review's verdict or summary. Nothing is posted.",
      ui: 'reviews/draft',
      cli: 'code-review draft',
    })
    .input(SaveDraftInput)
    .mutation(({ ctx, input }) => ctx.core.codeReview.saveDraft(input)),
  addComment: procedure
    .meta({
      tier: 'confirm',
      title: 'Add a line comment',
      description: 'Adds a comment on one line to your draft review. Nothing is posted.',
      ui: 'reviews/files',
      cli: 'code-review comment add',
    })
    .input(AddDraftCommentInput)
    .mutation(({ ctx, input }) => ctx.core.codeReview.addComment(input)),
  updateComment: procedure
    .meta({
      tier: 'confirm',
      title: 'Edit a line comment',
      description: 'Changes a line comment in your draft review, or whether it is posted with it.',
      ui: 'reviews/draft',
      cli: 'code-review comment edit',
    })
    .input(UpdateDraftCommentInput)
    .mutation(({ ctx, input }) => ctx.core.codeReview.updateComment(input)),
  removeComment: procedure
    .meta({
      tier: 'confirm',
      title: 'Remove a line comment',
      description: 'Removes a line comment from your draft review.',
      ui: 'reviews/draft',
      cli: 'code-review comment remove',
    })
    .input(DraftCommentIdInput)
    .mutation(({ ctx, input }) => ctx.core.codeReview.removeComment(input)),
  messages: procedure
    .meta({
      tier: 'read',
      title: 'Show the review chat',
      description: "Shows the PR's review chat, and whether the AI is still answering.",
      ui: 'reviews/chat',
      cli: 'code-review chat',
    })
    .input(CodeReviewIdInput)
    .query(({ ctx, input }) => ctx.core.codeReview.messages(input)),
  ask: procedure
    .meta({
      tier: 'confirm',
      title: 'Ask about a PR',
      description: 'Asks the read-only review chat about the PR, optionally quoting lines from its files.',
      ui: 'reviews/chat',
      cli: 'code-review ask',
    })
    .input(AskReviewInput)
    .mutation(({ ctx, input }) => ctx.core.codeReview.ask(input)),
  allowTests: procedure
    .meta({
      tier: 'never',
      title: 'Allow tests in a PR checkout',
      description: "Lets the review chat and AI review run the project's own scripts in this PR's checkout.",
      ui: 'reviews/chat',
      cli: 'code-review allow-tests',
    })
    .input(AllowTestsInput)
    .mutation(({ ctx, input }) => ctx.core.codeReview.allowTests(input)),
  post: procedure
    .meta({
      tier: 'never',
      title: 'Post a review',
      description:
        'Posts your review (approve, request changes or comment) with its line comments, from your account.',
      ui: 'reviews/draft',
      cli: 'code-review post',
    })
    .input(PostReviewInput)
    .mutation(({ ctx, input }) => ctx.core.codeReview.post(input)),
  attachImage: procedure
    .meta({
      tier: 'never',
      title: 'Upload an image',
      description: 'Uploads an image to the code host so it shows inline in your review.',
      ui: 'reviews/draft',
      cli: 'code-review attach-image',
    })
    .input(AttachImageInput)
    .mutation(({ ctx, input }) => ctx.core.codeReview.attachImage(input)),
});
