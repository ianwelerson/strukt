# 0059: Remote access and the iPhone app

Status: proposed on 15 November 2026 (D32.1)

## Context

Spaces run for hours, often while you're away from the Mac. When an agent asks a question or needs an approval, the space waits until you're back. The owner wants an iPhone app to see how work is going and to answer Strukt from anywhere: the Inbox, Queued, spaces, Home and Code Review. It doesn't need the editor, files or terminals.

Until now Strukt had no accounts and made no network calls of its own (principles, "Local first"). The engine listens only on a local socket that only you can open (`packages/api/src/server.ts`). A phone can't reach that socket. iOS also closes a phone app's connections in the background, so an alert that a space needs you has to come through Apple's push service, which needs a server.

## Decision

**Remote access is an optional feature, off by default.** While it's off, Strukt makes no calls for it and nothing about your work leaves the Mac. It's in Settings › Remote access and in the Features list in setup. Turning it on is the only way to sign in.

**Supabase is the server.** By default Strukt uses its own Supabase project. Settings › Remote access › Change server lets you use your own project instead. The repo's `supabase/` folder holds everything a project needs: migrations, row-level security, Realtime authorization and Edge Functions. Supabase does three things:

1. **Accounts.** Supabase Auth with Sign in with Apple, GitHub and an email code. The App Store requires Sign in with Apple when other third-party sign-ins are offered. On the Mac, sign-in opens your browser (PKCE) and comes back through the `strukt://auth` link. The engine keeps the session in the Keychain, so the phone can reach the Mac while the app is closed. Signing out and deleting the account work from both the Mac and the phone (App Store rule).
2. **Relay.** The Mac and the phone exchange messages over a private Realtime Broadcast channel per account and Mac. Realtime authorization lets only that account's devices join the channel. When the Mac is asleep, the phone's answers wait in an `outbox` table for up to 24 hours. The Mac reads them when it wakes, and an answer applies only if its card is still open.
3. **Push.** An Edge Function sends alerts through APNs, with each device's push token stored on the server. APNs gets the alert encrypted. The app's notification service extension decrypts it on the phone. If it can't, the phone shows only "Strukt needs you".

**End-to-end encryption.** The server stores accounts, device public keys, push tokens and encrypted messages, and can't read any message. Each Mac and phone has its own X25519 key pair in its Keychain. Pairing exchanges the keys through a QR code shown on the Mac, or a 6-digit code that expires after 5 minutes. Both screens then show the same four words to confirm that no one swapped a key on the way. Messages are encrypted with XChaCha20-Poly1305, and each carries a counter per device. The receiver refuses repeats and messages older than 5 minutes. Removing a phone deletes its key on both sides and starts a new pairing key.

**What the phone can do.** A procedure is reachable from a phone only when its meta says `remote: 'read'` or `remote: 'act'`. The engine refuses every other call before it reaches the router. Settings › Remote access › What your iPhone can do groups the `act` procedures into four switches:

- answer questions and approvals,
- change the queue and start spaces,
- pause and stop spaces,
- message agents and Home.

A phone never sees files, diffs beyond Code Review's summary, terminals, settings, secrets or provider tokens. It never changes an approval level (ADR 0058). Approving, requesting changes and merging PRs, and marking a PR ready, stay on the Mac. A to-do that needs a secret tells you to do it on the Mac. Each remote call is a `remote.call` event in Activity, naming the device that made it.

**The Mac stays the source of truth.** The phone holds no state of its own beyond a cache of what it last saw. The engine runs remote calls through the same router as the app, CLI and TUI. The parity rule still holds: every remote procedure exists in the other clients too.

**Keep this Mac awake.** Remote access adds "Keep this Mac awake while spaces run" (on, and only when plugged in). It uses the governor's keep-awake. When the Mac is asleep anyway, the phone says so and shows when it last heard from it.

**The app.** `apps/mobile` is an Expo (React Native) app that shares TypeScript types and zod schemas through `@strukt/remote-protocol`. It takes its colors from the ui-kit's token values, dark and light, not from a VS Code theme. It's iPhone only at first. Android can follow on the same code.

## Consequences

- The principle "No account" becomes "No account unless you turn on Remote access". The v1 non-goal "accounts and sync" stays: Remote access syncs nothing. It passes encrypted messages between your own devices.
- Strukt runs a Supabase project and holds an APNs key. That needs a privacy policy, App Store privacy labels and a way to delete your account.
- A self-hosted server can't send push with Strukt's APNs key. Push for self-hosted servers stays an open question (plan, Open questions).
- New attack surface: a stolen, unlocked phone can answer approvals. Approvals on the phone ask for Face ID or the passcode. Removing a phone from the Mac cuts it off at once. The threat model (`docs/security/threat-model.md`) gets a Remote access section.
- New packages: `@strukt/remote-protocol` (layer 0 with `shared`) and `@strukt/remote` (the engine side, above `api`). Also `apps/mobile` and `supabase/`.
