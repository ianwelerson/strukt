# 0018: Notifications while the app is closed

Status: accepted on 6 November 2026. How clicks work changed on 7 November 2026 ([ADR 0023](0023-notification-clicks-carry-their-route.md)): the notification carries its route, the helper ends once it posted, and the app handles every click.

## Decision

1. **The daemon has a macOS notifications provider** (`macos`, in `apps/daemon/src/notifications.ts`). Like every notifications provider it is called by the core's notifier, so **Settings › General › Send notifications** turns it off with the rest.
2. **Only one of the two notifies.** The app subscribes to engine events with `showsNotifications: true` and shows each `notification.sent` itself. The core counts those subscribers (`notificationClients`) while they are connected, and the provider posts only when the count is 0. The app subscribes without a backlog, so it never replays a notification the daemon already posted.
3. **Inside a packaged app it posts as Strukt.** The packaged daemon runs as the app's binary with `ELECTRON_RUN_AS_NODE`. It starts that binary again as an app with one argument, `--strukt-notify=<base64url JSON>` (title, text and route, cut to the notifier's limits). That run opens no window, menu, tray or engine connection, hides from the Dock, shows the notification under Strukt's name and icon, and ends. Clicks: see ADR 0023.
4. **Elsewhere it falls back to `osascript`** (`display notification`), for a daemon from the sources or run by hand. The title and text are passed as arguments to a fixed script, never written into it.
5. **Tests never post real notifications.** Under Vitest the provider is off unless a test passes a fake runner.

## Why

- A notification is most useful when the window is closed: Needs you, a finished review or a PR waiting happen while you are elsewhere.
- Posting through the app's own binary gives the notification Strukt's name and icon and lets a click open Strukt, with no extra helper to build or sign, so it works the same in unsigned test builds.
- `osascript` needs nothing installed and works from any process, which covers development.

## Limits

- With `osascript`, macOS shows the notification as Script Editor's, and clicking it opens Script Editor, not Strukt. Only a packaged app avoids that.
- The first notification may ask for permission (for Strukt, or for Script Editor with `osascript`). Turning it off in System Settings › Notifications hides both paths' notifications, and Strukt can't tell.
- The helper is a second, short-lived Strukt process. The Dock icon can flash for a moment as it starts.
- An app from before this change doesn't say it shows notifications, so both would notify; the version handshake restarts a daemon of another build, which keeps them in step.
