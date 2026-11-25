# Tool caches and npmrc in the sandbox

Agents and local checks run under the OS sandbox (`packages/policy/src/sandbox.ts`), which keeps their writes in the space. Package managers and build tools write caches in your home folder by default (`~/.npm`, `~/Library/pnpm`, `~/Library/Caches/go-build`, `~/.cargo/registry`, `~/.gradle`), so without help they fail with `EPERM: operation not permitted`.

## What Strukt does

- **Caches go to a folder Strukt owns**, not to yours. `packages/policy/src/toolCaches.ts` sets the variables each tool reads: `npm_config_cache`, pnpm's store, cache and state folders, `YARN_CACHE_FOLDER`, `BUN_INSTALL_CACHE_DIR`, `GOCACHE`, `GOMODCACHE`, `GOPATH`, `CARGO_HOME`, `GRADLE_USER_HOME`, Maven's local repository (`MAVEN_OPTS`), `PIP_CACHE_DIR`, `UV_CACHE_DIR`, `CP_HOME_DIR`, `COREPACK_HOME` and `XDG_CACHE_HOME`. The folder is `~/Library/Caches/strukt/tool-caches`, or `<data folder>-tool-caches` when the data folder is elsewhere (`$STRUKT_HOME`). Agents' sessions get these variables with their sandbox, and so do local checks.
- **The sandbox allows writes to that folder too.** The folder is outside Strukt's data folder and holds no credentials.
- **Your own caches stay read-only to agents.** They are shared with the builds you run yourself outside any sandbox, so an agent that could write to them could change what your own builds use. That's why the sandbox isn't widened to `~/.npm` or `~/go` instead.
- **Xcode's DerivedData has no variable.** A blocked write there says to build with `-derivedDataPath build/DerivedData`, which keeps the output in the space.

## npmrc and private registries

`~/.npmrc` usually holds registry tokens, so it stays unreadable in the sandbox. Strukt writes a copy with only its settings to `config/npmrc` in the caches folder and points `npm_config_userconfig` at it:

- **Kept:** `registry`, `@scope:registry`, proxies, `strict-ssl`, `cafile` and other plain settings.
- **Dropped:** `_auth`, `_authToken`, `_password`, `username`, `email`, token helpers, client certificates and keys, every `//host/:…` line, any value that reads an environment variable (`${NPM_TOKEN}`) and registry URLs with a password in them. Comments go too.

The copy is written again for every session and every checks run, from the daemon outside the sandbox. The `config` folder is read-only to agents, so an agent can't point a later session at another registry.

When `~/.npmrc` holds no credentials at all, the sandbox lets tools read it too: some ignore `npm_config_userconfig`, like pnpm in a task run by turbo, whose strict env mode drops that variable. With a token in it, it stays unreadable and those tools print a warning that changes nothing.

So a private registry is reachable with its own URL, and packages that need no token install. Packages that need a token don't: tokens never enter the sandbox. Install those yourself in the space's terminal, or commit a project `.npmrc` that reads the token from your own environment when you run it.

Why not pass the token another way (an `npm_config_//host/:_authToken` variable, or a copy of the file with the token): anything a process in the sandbox can use, the agent can print, and then it is in the transcript. The project's setup command runs outside the sandbox when the space is made, so a token-backed install usually happens there. When an agent's install fails with a 401, Claude is told to ask you to run it in the space terminal (ADR 0056).

## Warnings that change nothing

npm 11 prints `Unknown env config "store-dir"` and `"cache-dir"`. Those two variables are pnpm's: pnpm 9 and 10 only read them as `npm_config_*` (they ignore `pnpm_config_*`), so dropping them would send those pnpm versions back to `~/Library/pnpm/store`, which agents can't write. pnpm 12 also keeps its locks in `/private/tmp/pnpm-*`, one of the temp folders the sandbox allows.

A `prepare` script that runs `husky` prints `could not write config file .git/config` and goes on: the repository's git config stays as it is. Hooks still run when `core.hooksPath` was set before, from your own install.

## Turbo

Run in a git worktree, turbo keeps its cache in the main checkout's `.turbo/cache`, outside the space, and fails to write it. Sessions and checks get `TURBO_CACHE_DIR` pointing at the space's own `.turbo/cache` (where turbo keeps it outside worktrees), unless the project's `turbo.json` sets `cacheDir`.

## When the sandbox blocks something

When an agent's tool output shows `Operation not permitted` with a path, the space's timeline adds a line that names the path and what to do instead. A failed check gets the same line at the end of its output.

## Accepted risk

The caches are shared by every space's agents and checks. An agent in one space could plant something in a cache another space's agent or checks then read. Those also run sandboxed, and your own builds never read these caches, so the reach is the same as the agent's own. Delete the folder to start clean.
