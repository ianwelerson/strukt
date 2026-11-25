# Remote access designs

Screens for Remote access and the iPhone app (plan D32, ADR 0059). Each file is one screen, in the app's dark tokens.

| File                       | Screen                                                     |
| -------------------------- | ---------------------------------------------------------- |
| `DesktopRemoteOff.dc.html` | Mac: Settings › Remote access, off                         |
| `DesktopSignIn.dc.html`    | Mac: sign-in dialog, email code step                       |
| `DesktopRemoteOn.dc.html`  | Mac: Settings › Remote access, on                          |
| `DesktopPair.dc.html`      | Mac: Pair an iPhone (QR code, typed code, four words)      |
| `PhoneSignIn.dc.html`      | iPhone: sign in                                            |
| `PhonePair.dc.html`        | iPhone: pair a Mac                                         |
| `PhoneInbox.dc.html`       | iPhone: Inbox                                              |
| `PhoneApproval.dc.html`    | iPhone: an approval in full                                |
| `PhoneLock.dc.html`        | iPhone: lock-screen alert with actions                     |
| `PhoneSpaces.dc.html`      | iPhone: Spaces                                             |
| `PhoneSpace.dc.html`       | iPhone: one space                                          |
| `PhoneUpNext.dc.html`      | iPhone: Up next                                            |
| `PhoneHome.dc.html`        | iPhone: Home chat                                          |
| `PhoneReview.dc.html`      | iPhone: Reviews                                            |
| `PhoneMac.dc.html`         | iPhone: Your Mac (set `asleep` to see the Mac-asleep view) |

Open a file in a browser to see the screen. The markup is plain HTML with inline styles. Three parts need the design canvas's runtime (`support.js`, not in the repo): the QR code in `DesktopPair`, the `{{…}}` values and the awake and asleep switch in `PhoneMac`. Read those parts from the source.

These are a starting point. The Mac screens must end up built from ui-kit components like the rest of Settings (AGENTS.md, UI rules). The iPhone app follows these layouts and the ui-kit's token values.
