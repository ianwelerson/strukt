# 0058: Approval levels per space

Status: accepted on 14 November 2026 (R3c-3)

## Context

The owner saw approval cards for commands a developer runs all day (installs, new branches, rebases, `pytest`, `make`). A queue of tickets can't run overnight when each space stops for those. The agent parity audit (`docs/testing/agent-parity.md`) listed the everyday commands that still asked.

## Decision

Each space has an **approval level** that says what its agent runs without asking. The guard (ADR 0003) takes it at each call. Three levels:

- **Ask often** (`light`): the allowlist as it was. The one change: a recursive delete of anything but a folder a build or install makes again (`node_modules`, `dist`, `.next`, `target`, `.venv`, temp…) and `find -delete` outside those folders now ask. Before, `rm -rf src` ran.
- **Ask for risky** (`medium`), the default: also runs
  - installs from the project's package manager (`pnpm install`, `pnpm add x`, `npm ci`, `yarn add`, `bun install`, `pip install -r`, `uv sync`, `poetry install`, `cargo add`, `go mod tidy`, `bundle install`), with no other registry, config, global place or URL or git package,
  - other ecosystems' tools: `pytest`, `ruff`, `black`, `mypy`, `cargo build|test|clippy`, `go test|build|vet`, `make <target>`, `rake`, `rspec` and more,
  - script files in the space (`node scripts/x.js`, `tsx`, `python3 x.py`, `./scripts/x.sh`, `bash x.sh`) and the project's own installed programs (`pnpm exec vite`, `npx vite` when installed),
  - git on the space's work: new branches, switching branches, `branch -d`, `tag`, `merge`, `cherry-pick`, `revert`, `pull`, `rebase` and `reset --soft|--mixed` while the branch isn't on the remote, `clean -n`,
  - GET and HEAD requests to any host (`curl`, `wget`) that write only in the space,
  - Docker reads (`ps`, `logs`, `inspect`, `compose ps|logs`…),
  - local databases: `sqlite3` on a file in the space, `psql`, `mysql`, `redis-cli`, `mongosh` on this Mac.

  It still asks for: big deletes (above), `git reset --hard`, `git clean -f`, `git checkout -- <file>` and `git checkout <file>`, `branch -D`, `stash drop|clear`, `tag -d`, interactive rebases, `--no-verify`, rebases and resets once the branch is on the remote, installs with another registry or `-g`, `npx` or `pnpm dlx` that download, inline code (`node -e`, `python -c`), programs outside the space, requests that send data to other hosts, database URLs on other hosts, migrations and pushes of `prisma` and `drizzle-kit`, deploy and release CLIs (`vercel`, `wrangler`, `terraform`, `semantic-release`…), Docker writes, `kill`, `open`, `ssh`, `brew install`, `gh`.

- **Don't ask** (`full`): runs every command in the space. Picking it shows a confirm that says what it means. It still asks for programs that act outside the sandbox: `sudo`, `open`, `osascript`, `launchctl`, `kill`/`pkill`/`killall`, `ssh`/`scp`/`rsync`, Docker and Podman writes (containers run outside the sandbox and can mount your home), `brew install` and the like.

At every level:

- The OS sandbox (ADR 0003, 0056) and the guard's refusal rules run first and don't change. Secrets, Strukt's data, other spaces and writes outside the space stay out of reach. `git push`, merges, renames of the branch and real-data requests stay refused.
- Host tools keep their cards: `push_branch`, `open_draft_pr`, `run_app` start, `request_approval`, ticket changes. Pushing and opening a PR are external and hard to take back. AGENTS.md says those confirm, and marking ready, approving and merging stay yours. Nothing in the plan says a level may skip them, so Don't ask doesn't.
- MCP tools from servers you added and unknown tools keep asking. They act outside the space, and their effects aren't visible to the guard. Always allow (ADR 0052) still covers them one by one.
- Always allow rules still apply on top of the level. A big delete never takes one.
- Code Review sessions, Ask tabs, planning and Home use no level: they stay read-only or act through cards.

Where it's set:

- `spaces.autonomy`, in Settings › AI › Approvals and per project in its AI tab (saved in `.strukt/project.json` like other project settings). Default Ask for risky.
- New space, Add to Up next (queue items carry the level into their space), and Home's Ready to create card each show the project's level and let you pick another.
- The agent is told its level (amended 15 November 2026). A working session's instructions carry one short paragraph for the level: what runs without asking and what asks the user, so it plans around the asks. When the level changes mid-session, the next turn's message starts with the new level's paragraph. The text lives in `@strukt/shared` (`AUTONOMY_AGENT_NOTE`) and the policy tests check each example it gives against the guard, so the two can't drift.
- In a space, a chip in the composer's row shows the level and changes it. Only you change it: the procedure is never available to agents. Each change is a `space.autonomy_changed` event in Activity. The guard reads the level at each call, so a change counts from the agent's next command.

## Why Ask for risky is the default

Work started from the queue runs while you aren't watching. Ask often stops it for every install and branch, which is what the owner hit. Don't ask runs deletes and history rewrites without a word. Ask for risky runs what a developer does without thinking and stops only for what is hard to undo or leaves the space, and the sandbox still holds behind it. Existing spaces move to Ask for risky with the migration, since asking less was the point of the change.

## Consequences

- Whether a rewrite touches pushed commits is judged from the remote-tracking ref of the space's branch (loose or packed), without running git. A branch pushed under another name, or a ref not fetched, reads as not pushed. Not finding the repository reads as pushed.
- `git checkout <name>` runs only when no file of that name is in the space, since checking out a file drops its changes.
- A project script (`pnpm deploy`) runs at every level, as before: the project's scripts are the project's call.
- A script file in the space runs at Ask for risky, and the guard can't see inside it. The sandbox is what holds it, as it holds project scripts.
