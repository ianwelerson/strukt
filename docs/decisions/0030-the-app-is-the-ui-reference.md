# 0030: The app is the UI reference, and the mock is retired

Status: accepted on 8 November 2026.

## Decision

The single-file UI mock (`apps/mvp`) is removed, with its dev script, its skill and every config entry that named it. The app (`apps/ui` on `@strukt/ui-kit`) is the only reference for how a screen looks. New UI matches the app's existing screens.

## Why

- The app had moved past the mock on almost every screen, so the mock pointed agents and contributors at an outdated look.
- Keeping two references in step cost time and caused drift.

## Consequences

- Earlier ADRs, DESIGN.md's layout notes and the plan's done notes still say "the mock". They mean that first design, kept as history.
- The plan needs republishing to its artifact URL.
