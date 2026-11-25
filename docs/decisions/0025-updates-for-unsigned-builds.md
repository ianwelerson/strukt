# 0025: Unsigned test builds update themselves

Status: accepted on 7 November 2026. Changes point 4 of ADR 0016 and of ADR 0022 ("off in unsigned builds"). Signed builds are unchanged.

## Decision

1. **Same feed, another installer.** An unsigned build reads the same feed as a signed one (`/updates/<channel>/darwin-<arch>/releases.json`, ADR 0022), on the same schedule and with the same channel rule. Only a newer version is offered, so it never goes back. Squirrel.Mac only installs an update signed with the running app's Developer ID, so an unsigned build installs it with Strukt's own updater (`apps/desktop/src/selfUpdate.ts`). Updates stay off from the sources, in a dev preview, without a feed and with `STRUKT_UPDATES=off`.
2. **The feed carries the ZIP's SHA-256.** The release upload hashes each ZIP itself, from the files `downloads.yml` checked against `SHA256SUMS.txt`, and refuses a file that doesn't match its line there. The manifest keeps the hash and the size (`zipSha256`, `zipSize`). The Worker puts them in the feed as `updateTo.sha256` and `updateTo.size`. Squirrel.Mac reads only the keys it knows, so signed builds are unaffected. A release without a hash can't be uploaded, and an unsigned build never installs an update the feed gives no hash for.
3. **Download.** Over HTTPS, from the feed's own origin only: the ZIP's address must be on it, and every redirect is checked against it, so one to another host fails. The feed itself follows no redirect. The download is capped (the feed's size, and 1 GB whatever it says) and refused when its SHA-256 differs.
4. **Checks on the app inside.** The ZIP is unzipped with `ditto -x -k` into a new private temp folder (`mkdtemp`, this user only). It must hold exactly one `Strukt.app`, with the running app's `CFBundleIdentifier`, a `CFBundleShortVersionString` equal to the offered version, its main binary, no symlink that points outside the bundle, and a signature that passes `codesign --verify --deep --strict` (unsigned builds are signed ad hoc, so this proves the bundle is whole, not who made it).
5. **Install on Restart to update.** The quit question comes first when work runs, as for signed updates. Then the bundle is swapped: the new app moves next to the old one (`.Strukt.app.incoming-<pid>`, copied with `ditto` when it is on another volume), the old one is renamed away (`.Strukt.app.outgoing-<pid>`), the new one renamed in, and the old one removed. Any failure renames the old one back, and Settings offers the download. The quarantine attribute is cleared from the checked app before it moves in. The app relaunches from the same path. A later launch removes what an interrupted swap left next to it.
6. **The engine follows.** The engine helper (`Contents/Frameworks/Strukt Engine.app`) comes with the new bundle at the same path. The running engine carries on through the swap, and the new app's handshake restarts it as its own build (ADR 0016, point 6).
7. **When it can't replace itself, it says so.** Running from the mounted disk image, from a translocated copy (`/private/var/folders/…/AppTranslocation/…`), from a folder it can't write, when the feed has no hash, when a check fails, or when the swap fails: Settings › Advanced › Updates says why in plain words and offers **Download the update**, which opens `/latest` for this Mac and channel in the browser. It never fails silently.
8. **What's new** comes from the feed: the offered version and its notes are kept when the update is ready, as for signed builds.
9. **A local feed only for tests.** `STRUKT_UPDATE_TEST_URL=http://127.0.0.1:<port>` when packaging an unsigned build makes it read that feed. The runtime records `testFeed: true`, the app accepts a loopback `http` feed only then, and only when unsigned, and the release checks (`tooling/scripts/check-build.mjs`) fail such a build. Nothing at run time can point a normal build at another feed.

## Threat model

- **The only evidence is the checksum, served over HTTPS from Strukt's own domain.** The feed and the ZIP come from `downloads.strukt.app`. Whoever can write that feed decides what the app installs.
- **Anyone with write access to the `strukt` R2 bucket, or the rights to publish a release (which runs the upload), can ship an update** to every unsigned test build. So can whoever controls the Worker or the domain's DNS and TLS. There is no signature only the maintainer can make.
- **What it does stop:** a network attacker without a valid certificate for the domain, a redirect to another host, a truncated or corrupted download, a ZIP of another app or another version, links that reach outside the bundle, and a bundle whose ad hoc seal is broken.
- **Why that is acceptable:** these are test builds, for testers who already install unsigned builds by hand and approve them in Privacy & Security, trusting the same release and the same site. The updater adds no trust they didn't give. Signed builds keep Squirrel.Mac and Apple's Developer ID check, and once signing is on, test builds are signed too and leave this path.
- **Same-user processes stay out of scope** (as in the threat model): they could replace the app themselves.

## Why

- Testers should get each test build without downloading and approving it by hand.
- Doing it only when unsigned keeps the stronger path for every signed build.
- An atomic rename on the same volume means the app is always either the old version or the new one.

## Consequences

- Unsigned builds update themselves once the feed carries hashes. Releases uploaded before this have none, so they offer the download instead.
- The manifest and the feed carry two more keys. The Worker needs no change beyond passing them on.
- The running engine may read files of the new bundle until the handshake restarts it, as with Squirrel.Mac.
