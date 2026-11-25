# 0060: Strukt ships for Apple silicon only

Status: accepted on 15 November 2026. Narrows ADR 0016 (DMG and ZIP for both Macs) and point 4 of ADR 0037 (the Intel app built and opened on the owner's Mac). The channels and update feeds of ADR 0022 are unchanged.

## Decision

1. **Releases build the Apple silicon app only.** `pnpm release:local` builds, checks and publishes `arm64`. It runs only on an Apple silicon Mac and no longer needs Rosetta. The release workflow's matrix has the same one build.
2. **0.9.0-alpha.15 is the last Intel release.** Intel Macs keep it. A channel keeps each Mac type's newest release besides its newest two, so the Intel update feed and `/latest?mac=x64` keep serving 0.9.0-alpha.15 and its files stay on R2.
3. **The website offers one download.** The button links the Apple silicon build, with no menu and no chip detection. `/download/x64/` stays, so an old link still reaches the last Intel release.
4. **Building for Intel still works by hand.** `make --arch=x64`, the per-arch runtime and `check-make.mjs --arch x64` are unchanged, so a one-off Intel build is possible without code changes.

## Why

- Checking the Intel app opens it under Rosetta. On macOS 27 that shows a warning that the app won't open in a future macOS, and macOS 28 drops Rosetta, so the check would stop working on the owner's Mac.
- Strukt runs agents, editor servers and dev servers side by side. Intel Macs are the slowest place to do that, and the newest macOS no longer runs on them.
- One build halves release time and the files to keep, and drops the Intel platform packages from what a release has to check.

## Consequences

- People on Intel Macs get no new versions. Their app keeps working at 0.9.0-alpha.15.
- `pnpm install` still fetches the Intel platform packages (`supportedArchitectures`), so a by-hand Intel build stays possible. Dropping them is a later cleanup.
