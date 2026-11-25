# 0008: Code Review checkouts, review sessions and posting

Status: accepted on 5 November 2026

## Decision

1. **A PR is checked out from your own clone.** When the PR's repo is a project you added, its head is fetched into that repo (`refs/strukt/reviews/<id>` and `<id>-base`) and checked out as a detached worktree under `<data>/reviews` (or the `review.checkoutRoot` setting). With no project for the repo, Strukt keeps its own bare clone under `<data>/reviews/clones`. The refs and the worktree are removed when you hide the PR, it closes or merges, or it leaves the list.
2. **Checkouts count toward memory like spaces.** Review sessions start with `STRUKT_SPACE_ID=<review id>`, and the daemon hands the governor every PR with a checkout as a governed entry (status `review_checkout`, which never takes a work slot).
3. **Review sessions only read.** The AI review and the review chat run in the checkout in the guard's `review` mode, under the sandbox without any writable branch. Nothing a review session asks for becomes an Inbox card: what the guard would ask about is refused. Running the project's tests is a per-PR switch you turn on (`review_tests`): it allows the project's own scripts, never a file edit, and only behind the guard; with no guard the session stays read-only. Settings › Code Review can turn the switch off for every PR.
4. **Posting is only yours.** `codeReview.post` is tier `never` and takes `confirmed: true`, sent only by the Post dialog. Strukt never approves, requests changes or comments by itself; the AI review writes a draft you edit. The draft follows the newest report until you change it.
5. **Pre-review is one at a time**, off by default, only when memory is fine (governor level OK and free memory above the start threshold), on the small model, and never for a PR already reviewed at its head.
6. **Images upload only where the host has an API for it** (`uploadImage`). GitHub has none for apps, so on GitHub the Draft tab offers no image upload and a link is pasted instead.

## Why

- Fetching into your clone reuses objects you already have and needs no second copy of the repo; a detached worktree keeps the PR's code away from your branches.
- A review is about someone else's code; the safest default is that nothing runs and nothing changes.

## Consequences

- The `reviews` folder shows under Activity › Disk as PR checkouts.
- A code host without `prHeadRef` is fetched by head branch name, which misses PRs from forks.
- Code host providers gain `parsePrUrl`, `prHeadRef`, `postReview` and `uploadImage`; `PrComment` carries the side and the comment it answers.
