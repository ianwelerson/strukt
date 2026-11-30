# 0076: Every requirement runs in Orca

Status: accepted on 29 November 2026.

## Decision

1. **A workflow's requirements all run in the Orca plugin,** as in Strukt for Mac. None is skipped because the plugin runs elsewhere.
2. **The code review and the preview check run as check agents.** Strukt starts a second agent in the workspace, the same kind its own agent is (Claude Code or Codex), in a terminal you can see, with its task on the command line. It reports through the `strukt_report_check` tool and its terminal closes.
3. **A check agent only reads.** Claude Code runs without its edit tools and with a hook that refuses every shell command but reading ones (git's reading commands, file viewers and search, the orca CLI's browser commands, a copy into the check's evidence folder). Codex runs in its read-only sandbox.
4. **What a check finds goes to the workspace's agent, once per check,** and the check runs again on the commit that fixes it. A check starts on its own at most three times per phase, and only while the workspace's agent isn't working. A check that never reports fails after 20 minutes, or 45 seconds after its agent goes idle.
5. **The preview check reads the preview's URL from the repo,** `strukt["verify.previewUrl"]` in `.strukt/project.json`, with the screen sizes, the files that aren't UI and the design reference (`verify.reference`, a page's URL or an image in the repo) next to it. The Mac app keeps keys it doesn't know when it writes that file.
6. **The explanation and the PR's evidence read the PR with the GitHub CLI.** A description without a How to test section goes back to the agent once. GitHub takes images only through its page, so you add the screenshots and say so.
7. **Open PR moves on once its PR is open,** opened by you or by the agent when you press Have the agent open it. The wrap-up note posts on the ticket a workspace came from, after you confirm.
8. **Only the workspace's own agent moves its workflow.** An agent another Strukt plugin starts there for its own task carries `STRUKT_TASK`, and its turns are left out. Strukt sees the mark at launch or, when its hook ran first, from the agent's helpers.

## Why

- A workflow that says Review and passes it at once tells you something was checked when nothing was.
- Orca already runs the agents and the browser. Using them keeps the plugin free of its own AI calls, accounts and browser, and keeps the check where you can watch it.
- A dashboard's Change with AI ran in a followed workspace and made Strukt ask to approve a plan nobody wrote.

## Consequences

- Each check spends the agent's tokens, like the Mac app's review does.
- The read-only hook is a guard for a well-meaning agent, not a sandbox. The check runs as you, in your workspace.
- The Mac app doesn't use `verify.previewUrl` or `verify.reference` yet: its preview comes from the space's environment and its design references from Settings.
