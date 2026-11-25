# 0063: A new iteration gets a new PR on a new branch

Status: accepted on 19 November 2026.

## Context

A space's PR merges and the space is done. Then more work comes up in the same space: a ticket moved back from QA, or a follow-up. Work could already start another iteration for a tracker item that came back, but the iteration started stuck. The workflow stayed finished, the space still pointed at the merged PR, and the branch still held the merged commits. After a squash merge, a PR opened again from that branch would carry the merged work a second time.

## Decision

1. **An iteration ends with its PR.** A merged or closed PR belongs to the iteration it was opened in (`iteration` is kept on the PR's record). The space's current PR is this iteration's, or one from an earlier iteration that is still open.
2. **Start a new PR** (`prs.newIteration`) starts the next iteration for any space, with or without a ticket. Work's Start iteration uses it too.
3. **After a merge, the space moves to a new branch** from its updated base, named after the old one with the iteration's number (`feat-x-2`, then `feat-x-3`, skipping names in use). Commits made after the merged PR's head are carried over. The merged branch is left as it was. Nothing is force-pushed, and the new branch has no upstream, so a bare `git push` never lands on the base.
4. **With the PR still open**, the iteration goes on it, on the same branch.
5. **The workflow goes back to its first build phase.** An approved plan holds. Approvals of commits, cards and the PR draft are cleared.
6. **Uncommitted changes stop it**, and nothing changes. A conflict while carrying commits over also leaves everything as it was.
7. **Opening a PR from a branch whose PR merged in this iteration is refused**, with Start a new PR as the way on.
8. The Overview's Pull request card lists earlier PRs with their iteration, and the timeline shows merges and iterations.

## Why

A new branch keeps the next PR's diff to the new work after any merge style, needs no force-push, and leaves the merged PR's branch intact. The trailing number keeps the ticket's key in the branch name, so trackers still link it.

## Consequences

- A space can have many PRs over its life. `prs.history` lists them.
- The space's branch changes between iterations. Anything that keys on the branch reads it from the space.
