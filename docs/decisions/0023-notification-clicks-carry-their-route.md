# 0023: Notification clicks carry their route

Status: accepted on 7 November 2026. Replaces the click handling in [ADR 0018](0018-notifications-while-the-app-is-closed.md) (point 3 and the limits about clicks). The rest of 0018 stands.

## Context

A notification the daemon posted while Strukt was closed opened its screen only when it was clicked within the helper's 60 seconds. Three things lost the route:

1. **The route lived only in the helper's memory.** The notification itself carried nothing: its identifier was a random one, so a click that reached any other process could not tell which screen it was about.
2. **The helper's quit took the notification back.** Electron removes the notifications a process posted when that process quits normally. Once the helper quit, Notification Center had nothing left to click. Notifications the app showed itself went the same way when the app quit.
3. **A running app dropped it.** After a click, the helper opened Strukt with `open --args --strukt-route=…`. Arguments reach only an app that starts, so a Strukt already running came forward on the screen it was on.

The app also never noticed when the engine it was connected to stopped and another one started (each run has its own token). It kept the old connection: reads failed, no events came, and the new engine, seeing no app, posted notifications through the helper while the app was open.

## Decision

1. **The identifier carries the route.** Every Strukt notification, from the app or the helper, has the identifier `strukt:<route>#<unique>` (`notificationId` in `@strukt/shared`), with an empty route when it has none. Only a route of the shape `view` or `kind/id` is written or read back.
2. **The helper posts and ends.** It posts the notification and ends itself with `SIGKILL` as soon as macOS confirms it has it (the notification's `show` event). That skips the normal shutdown that would take the notification back. The helper holds no other state. If posting fails or macOS hasn't taken it within 10 seconds, it quits normally. It no longer waits for clicks or opens the app.
3. **Every click goes to the app.**
   - **Strukt not running:** macOS starts it with the click as its launch info. The app reads the route from the identifier in the `ready` event's launch info and opens that screen.
   - **Strukt running:** the app picks up every notification in Notification Center it doesn't hold yet (`Notification.getHistory()`), when it starts and each time it connects to an engine again (the helper posts only while no app is connected). A click on any of them opens its screen, like a click on one the app showed.
   - **The app's own notifications:** the app holds on to the last 100, so Electron doesn't collect them and take them back from Notification Center.
4. **The app follows the engine across restarts** (`engineLink.ts`). When the event stream closes, the app checks which engine answers. If it is the same run, the stream reconnects by itself. If it is another run, the app moves to it. If none runs, it tries again with a backoff from 0.5 to 10 seconds. A reconnect never starts an engine. The next `strukt` command or app start does that. After each connect the app subscribes to events again, so the engine knows it shows notifications.

5. **A notification is never shown twice.** Each `notification.sent` event says whether an app was connected to show it (`appShows`). When the app's event stream reconnects to the same engine it catches up on what it missed, and it skips the notifications the engine posted itself meanwhile.

## Why

- The notification is the only thing every path shares: the banner, Notification Center, a cold start and a running app. Putting the route in it removes the timing window and the argument passing.
- macOS's own launch and delivery paths need no URL scheme, no extra process kept alive and no `open` script.

## Limits

- A click in the moment between the helper posting and ending (a fraction of a second) reaches the helper, which does nothing with it.
- Notifications the app showed are taken back by Electron when the app quits, so they leave Notification Center then. The helper's notifications stay.
- macOS keeps an ad hoc signed build's notifications apart from every other build's, so after an update the new build can't pick up the old one's. A signed build keeps one place across updates.
- `Notification.getHistory()` needs a signed app, ad hoc included. A build without any signature can't pick up notifications from Notification Center. Clicks that start the app still work.
- With `osascript` (a daemon from the sources), clicks still open Script Editor.
