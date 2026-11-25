# Architecture summary (security audit 2026-11)

## Product, principals and protected resources

Strukt is a local macOS desktop app plus a per-user background daemon. Everything runs as the logged-in user. There are no accounts, no network listeners and no telemetry.

Principals:

- **The user**, through the Electron app (`apps/desktop`, renderer in `apps/ui`) and the CLI (`apps/cli`).
- **Other local users and processes of other uids**: must not reach the daemon socket, `daemon.json` (token), the database or logs.
- **Same-uid processes that are not Strukt** (for example a script in a repo the user cloned): same OS authority as the user; only the per-start token separates them from the daemon API by design.
- **AI agents running inside a space** (planned, D5/D7): lower trust than the user. `packages/policy` is the guard that decides which bash commands an agent may run. It is the main in-scope trust boundary that is not enforced by the OS.
- **Repository content** (the projects the user adds): untrusted input for project detection, worktree creation and the untracked-file copy into a space.
- **Web content in the renderer**: must not reach Node or the daemon.

Protected resources: the daemon token and socket, the SQLite database (`strukt.db`), Strukt's state folder, the user's SSH keys, cloud credentials and Keychain, protected git branches (main, release, environment bases), the right to merge or mark PRs ready (always the user's), and files outside a space's worktree.

## Stack and offline limits

TypeScript (strict, ESM) on Node 24+/26, pnpm workspaces, Turborepo, Vitest. tRPC 11 over HTTP and WebSocket on a Unix socket (`ws`, `@trpc/server/adapters/standalone`). SQLite via better-sqlite3 + drizzle. Electron 45 with Electron Forge and Vite. tree-sitter-bash (WASM) through web-tree-sitter for the policy parser. A small N-API C addon (`packages/native-darwin/native/addon.c`) wraps `clonefile`, `host_statistics64` and process footprint.

Local execution for this audit: a macOS `sandbox-exec` profile with no network, an empty allowlisted environment, read-only target and toolchain, scratch-only writes, exec limited to node/esbuild, CPU 30 s, file size 2 MiB, wall clock 60 s and a 256 MiB V8 heap. This is enough for library harnesses (policy, path helpers, logger). Starting the daemon, Electron, git worktrees or the native build is not attempted.

## Entry surfaces and important paths

1. Daemon API: `packages/api/src/server.ts#startApiServer` listens on `<home>/daemon.sock`; `isAuthorized` checks `Authorization: Bearer <token>` on HTTP (`createContext`) and on the WebSocket upgrade. Router in `packages/api/src/router.ts`.
2. Runtime discovery: `packages/api/src/runtime.ts` (`daemon.json`, 0600), `packages/api/src/start.ts#connectDaemon/ensureDaemon` (detached spawn), `apps/daemon/src/lock.ts#acquireLock`, `apps/daemon/src/boot.ts` (0700 data folder), `packages/shared/src/paths.ts` (`STRUKT_HOME`).
3. CLI: `apps/cli/src/program.ts`, `options.ts`.
4. Electron: `apps/desktop/src/main.ts`, `preload.ts` (bridge with `strukt:command` and `strukt:badge`), `security.ts` (web preferences, CSP, navigation allowlist), `forge.config.ts` (fuses, asar).
5. Policy: `packages/policy/src/rules.ts#checkBash` -> `bash.ts#parseBash`; rules for push, merge, rename, writes outside the space, tampering, secrets, obfuscation and read-only modes. Not yet wired to an agent hook (plan D7.2), so today it is a library contract.
6. Spaces: `packages/core/src/spaces/create.ts`, `files.ts#copyFilesIntoSpace` (`insideRoot`), `ports.ts`, `packages/git/src/*` (argument-list `execFile`), `packages/core/src/projects/detect.ts`.
7. Native: `packages/native-darwin/native/addon.c`, loaded by `packages/native-darwin/src/index.ts`.
8. Logging: `packages/shared/src/log.ts` (pino with key and pattern redaction).
9. Supply chain: `.github/workflows/ci.yml`, `pnpm-workspace.yaml` (`allowBuilds`, `minimumReleaseAgeExclude`), `pnpm-lock.yaml`.

## Trust boundaries and strongest control

| Boundary                                | Strongest source-visible control                                                                                              |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Other uid -> daemon                     | 0700 data folder (`boot.ts`), umask 0177 + chmod 0600 socket, 0600 `daemon.json`                                              |
| Same uid without token -> daemon        | 256-bit per-start token, `timingSafeEqual`, checked on HTTP and WS upgrade                                                    |
| Renderer web content -> main/Node       | sandbox, contextIsolation, no nodeIntegration, fixed two-channel bridge, CSP header, `will-navigate` filter, window-open deny |
| Agent -> repo/host/secrets              | `checkBash` denylist over tree-sitter commands plus raw obfuscation scan                                                      |
| Repo content -> files outside the space | lexical `insideRoot`, `lstat` leaf check, git via `execFile`                                                                  |
| Logs -> secrets                         | `redact`/`redactText`                                                                                                         |

Deployment facts not in source: code signing and hardened-runtime entitlements, notarization, how the production renderer is served (CSP via `onHeadersReceived` for `file://`), and how agents will invoke the policy hook.

## Comparable baseline

Local-socket daemons with bearer tokens (Docker Desktop, language servers) accept that same-uid code is trusted. Agent command guards in coding tools are known to be bypassable when they rely on command-name denylists; that pattern strengthens policy findings rather than dismissing them.

## Prior runs

No prior `coverage-ledger.json` or `findings.json` exists for this repository. This is the first run; nothing is carried or excluded.

## Companion selection

- `DESKTOP-MOBILE-AND-LOCAL-IPC.md`: Unix-socket API with token peer auth, lock/runtime files, Electron bridge and navigation.
- `PROTOCOLS-RPC-AND-MESSAGING.md`: tRPC HTTP batch + WebSocket subscriptions on one socket.
- `CLIENT-SIDE.md`: renderer CSP and navigation.
- `AI-AND-LLM.md`: the policy guard is the agent action boundary.
- `RESOURCE-EXHAUSTION-AND-AVAILABILITY.md`: daemon request handling, parser on agent input.
- `MEMORY-SAFETY-AND-BINARY.md`: the N-API C addon.
- `SUPPLY-CHAIN-AND-RELEASE.md`: CI workflow, pnpm build-script allowlist, Electron fuses and packaging.

Not selected: `WEB-PROTOCOL-AND-AUTH.md` (no web auth, cookies or network listener), `CLOUD-AND-DEPLOYMENT.md` (no cloud deployment), `DATA-ISOLATION-AND-LIFECYCLE.md` (single user, no tenants).
