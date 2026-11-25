# 0007: Workflows, requirements and what Strukt does on a PR by itself

Status: accepted on 5 November 2026, amended on 9 November 2026 (projects with no checks)

## Decision

1. **The daemon drives the phases.** A space's workflow (its own, its environment's, else the `workflow.default` setting, Free-form by default) is checked whenever a turn ends, a card is answered, checks or a review finish, or the PR is read. A phase ends only when all its requirements pass or pass without running for a listed reason (turned off, no ticket, an earlier review still holds, your approval to keep several commits). Nothing else waives a requirement, including your Finish phase button.
2. **Phase kinds come from names.** Scope, Build, Inspect, Open PR, Confirm and Wrap up get built-in behavior; any other phase name is one you finish yourself. Workflows are stored as YAML in the database; the built-in ones aren't stored and can't be changed.
3. **Requirements that verification builds aren't accepted yet.** `preview`, `visual_match` and `pr_evidence` are reserved names: a workflow naming them is refused until D14, and Ship as draft PR adds them then. A requirement that can't run is never shown as passing.
4. **External actions wait for you.** Opening a PR, posting the wrap-up note, moving a stacked PR and re-requesting review happen from a card you answer or a button you click. Fix requests (failing checks, review findings with Decide for me, conflicts and falling behind when those settings are on) go to the space's own agent, at most twice per commit.
5. **Never by Strukt:** marking a PR ready, approving, merging. Mark ready is only your click, after a confirm (`prs.markReady`, tier `never`).
6. **Local checks run in the space's worktree** at its exact commit with no uncommitted tracked changes, not in a separate checkout, so they reuse its dependencies. A commit made while they run voids the result.
7. **The app window changes only the Pull requests settings** (`settings.setPr`), not any setting.

## Why

- Requirements the user can't trust are worse than none; refusing an unbuilt requirement keeps "passed" meaning passed.
- A fresh checkout per run would need its own dependencies; the worktree already has them, and the clean-tree rule keeps the result bound to the commit.

## Consequences

- Run CI once holds the Draft PR phase's local checks until its other requirements pass, so they run once on the final commit before the push (built after D14).
- Local checks processes don't carry a space marker yet, so the governor doesn't count them toward the space.

## Amendment: projects with no checks (owner's answer, 9 November 2026)

Real runs found that a project with no checks command could never push a space or open its PR: the local checks requirement waits forever and a push needs a pass on the exact commit. Owner's answer: such a space hands the push and the PR to you.

1. **Strukt never pushes it on its own.** With no checks command, a push or a PR asked for by an agent (Home's tools) or by a workflow step is refused with the reason, and the refusal tells the agent to hand it to the user. Updating the branch and moving a stacked PR count too: with Rebase PRs when the base moves on, a stacked space without checks waits on the card instead.
2. **You can.** Push, Push newer commits and Open draft PR stay in the space's Review and PR panel. Each asks first, as external actions do. Cards you answer and Outbox items you send count as yours.
3. **The space says so.** The Pull request section shows "No checks set for this project. Push and open the PR yourself when it's ready." with Set up checks (the project's Each space settings). A Ready to push card (a to-do in Needs you) comes once per commit when the Draft PR phase's other requirements pass, or when an agent was refused. The Draft PR phase waits instead of raising Open a draft PR.
4. **The requirement still never passes.** The local checks requirement waits with that note. Once you opened the PR it stands aside (`skipped`) with "You pushed and opened the PR yourself", a listed reason like point 1's.
5. **Projects with checks are unchanged.** Before any push, the checks run on that commit, and they are never skipped.

Pushes without checks are recorded on `space.pushed` with `withoutChecks: true`.
