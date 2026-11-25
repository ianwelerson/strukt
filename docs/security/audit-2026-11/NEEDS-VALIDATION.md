# Needs validation

Leads with a real source path whose decisive fact is outside source or the audit sandbox. They have no severity and are not confirmed vulnerabilities. Generated from `findings.json`.

## Release builds keep the RunAsNode fuse on, so any same-user process can run code as the signed Strukt binary

- **Fingerprint:** `apps/desktop/forge.config.ts:FuseV1Options.RunAsNode-enabled-in-release`

apps/desktop/forge.config.ts sets FuseV1Options.RunAsNode to true for every build, including release builds, because the daemon is planned to run as the Electron binary with ELECTRON_RUN_AS_NODE=1 (packages/api/src/start.ts ensureDaemon). With the fuse on, any process of the same user can start the packaged Strukt executable with ELECTRON_RUN_AS_NODE=1 and an arbitrary script, and that script runs under Strukt's code-signing identity. On macOS that identity is a real boundary between same-uid processes: Keychain item ACLs created by Electron safeStorage (planned for API keys and integration secrets) and TCC privacy grants (for example folder or Full Disk Access that an IDE is likely to be granted) are bound to it. Whether this is exploitable depends on facts not present in source: signing and hardened-runtime entitlements (no osxSign config exists yet), which TCC grants the shipped app receives, and whether any identity-bound Keychain item exists. Today no code calls safeStorage and apps/desktop/src/main.ts does not yet call ensureDaemon, so there is no protected resource under this identity in the current tree.

**Claimed root cause.** The RunAsNode fuse is enabled unconditionally in the packaging config so the daemon can reuse the Electron binary as Node, which leaves the signed app executable usable as a general Node interpreter by any same-user process.

**Trace**

| Step        | Location                          | Scope              | What happens                                                                                                                                                  |
| ----------- | --------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| entrypoint  | `packages/api/src/start.ts:88`    | ensureDaemon       | The daemon start path sets ELECTRON_RUN_AS_NODE=1 when the runtime is Electron; any same-uid process can set the same variable when launching the app binary. |
| propagation | `packages/api/src/start.ts:79`    | ensureDaemon       | spawn(execPath, [...loaderArgs(entry), entry]) runs the Electron executable as Node with a script argument, the same interface another process would use.     |
| sink        | `apps/desktop/forge.config.ts:31` | FusesPlugin config | [FuseV1Options.RunAsNode]: true is baked into every packaged binary, so the signed Strukt executable honors ELECTRON_RUN_AS_NODE for any caller.              |

**Evidence**

- `apps/desktop/forge.config.ts:28`: Comment states the fuse stays on because the daemon runs with ELECTRON_RUN_AS_NODE; no build-type condition, unlike the inspect fuse on line 35.
- `apps/desktop/forge.config.ts:10`: packagerConfig has no osxSign, entitlements or hardened-runtime settings, so the shipped identity and entitlements are not observable in source.
- `apps/desktop/forge.config.ts:33`: NODE_OPTIONS and (in release) inspect arguments are disabled, so RunAsNode is the remaining same-user code-injection route into the signed binary.
- `packages/api/src/start.ts:70`: ensureDaemon is the only consumer of the fuse; apps/desktop/src/main.ts does not call it yet, and no code in apps or packages calls safeStorage yet.

**Blockers**

- Release signing and hardened-runtime entitlements are not in source (no osxSign or entitlements file), so it is unknown whether the shipped binary carries a stable Developer ID identity that Keychain ACLs and TCC would bind to.
- No identity-bound protected resource exists in the current tree: safeStorage is not called anywhere and the plan only says secrets will move to the Keychain (plan line 727), so a concrete disclosure cannot be demonstrated.
- Which TCC grants the shipped app obtains (Documents, Desktop, removable volumes, Full Disk Access, Automation) is a runtime and user-consent fact that cannot be observed from source or in the audit sandbox.

**How to resolve**

- Local (bounded fixture): Build a signed, notarization-equivalent release with the planned osxSign settings on a test Mac with a dummy user. Have the app store a dummy secret via safeStorage and grant it access to a dummy folder in ~/Documents. From Terminal as the same user run: ELECTRON_RUN_AS_NODE=1 /Applications/Strukt.app/Contents/MacOS/Strukt -e "console.log(require('fs').readdirSync(process.env.HOME + '/Documents/dummy'))" (also launched via a LaunchAgent so Strukt is its own responsible process), and check whether the dummy folder listing or the 'Strukt Safe Storage' Keychain item is reachable without a prompt that a plain Terminal-launched node would get. Repeat with the fuse off and the daemon started from a separate signed helper to confirm the fix closes it.
- Owner-observed: Owner checks the release pipeline: run `npx @electron/fuses read --app /Applications/Strukt.app` on a shipped build to confirm RunAsNode state, `codesign -d --entitlements - /Applications/Strukt.app` for hardened runtime and entitlements, and list which TCC services the app requests in its Info.plist usage strings.

## push-before-checks is a single boolean not bound to the pushed commit

- **Fingerprint:** `policy/rules/checks-passed-not-bound-to-commit`

PolicyContext.checksPassed is one boolean for the whole script. A script that creates a new commit and then pushes it (`git commit --allow-empty -m wip && git push origin feat-x`) is allowed when checksPassed is true for the earlier commit. Whether this is reachable depends on how the future D7.2 hook computes checksPassed and whether it splits compound scripts.

**Claimed root cause.** rules.ts:19 models 'checks passed on the commit about to be pushed' as a boolean with no commit id, and rules.ts:149 cannot tell which commit a push in the same script will send; the plan requires the check 'on the exact commit'.

**Trace**

| Step        | Location                           | Scope                      | What happens                                                                                               |
| ----------- | ---------------------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------- |
| entrypoint  | `packages/policy/src/rules.ts:193` | checkBash                  | Agent-supplied bash script enters the guard; parseBash returns simple commands with literal name and args. |
| propagation | `packages/policy/src/rules.ts:19`  | PolicyContext.checksPassed | Boolean, no SHA.                                                                                           |
| sink        | `packages/policy/src/rules.ts:149` | checkGit                   | Push allowed whenever checksPassed is true, regardless of commits made earlier in the script.              |

**Evidence**

- `packages/policy/src/rules.ts:19`: checksPassed: boolean documented as 'on the commit about to be pushed'.
- `packages/policy/src/rules.ts:149`: Single boolean test.
- `docs/plan/strukt-build-plan.html:555`: Plan: pushing before local checks pass is refused 'On the exact commit'.
- `docs/plan/strukt-build-plan.html:1015`: The hook that would supply checksPassed is step D7.2, not built yet.

**Blockers**

- No caller computes checksPassed yet (PreToolUse hook is plan step D7.2), so it is unknown whether the hook binds the value to HEAD at call time, re-evaluates per command, or refuses scripts that commit before pushing; the library alone allows the sequence (observed ALLOW in agents/v-policy-git/artifacts/results.json, group c13_checks_binding).

**How to resolve**

- Local (bounded fixture): When D7.2 lands, in a fixture space with a passing check record for commit A, run the hook on `git commit --allow-empty -m wip && git push origin <space-branch>` and on a separate commit-then-push pair; expect DENY push-before-checks for the new commit B. If the hook passes a boolean computed for A, the finding is confirmed.
