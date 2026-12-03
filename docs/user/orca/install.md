# Install

Strukt for Orca is in alpha. It works end to end and may still change, and feedback is welcome in the [repo's issues](https://github.com/ianwelerson/strukt/issues). Install it from Orca's plugin directory, or from the Strukt catalog. Each plugin is separate: install the ones you want.

## Install from Orca's plugin directory

Open [Strukt's page](https://orca.dev/plugins/ianwelerson/strukt) and install the plugins you want. Orca lists the access each one asks for before you approve it. The [reference](reference.md#strukt) lists it too.

## What you need

- Orca 1.4.280 or later, on macOS (1.4.259 for Strukt Dashboards and Strukt Editor alone).

## Install from the Strukt catalog

```bash
ORCA=/Applications/Orca.app/Contents/Resources/bin/orca
$ORCA plugin catalog add ianwelerson/strukt --ref release/orca
$ORCA plugin install ianwelerson.strukt
$ORCA plugin install ianwelerson.strukt-dashboards
$ORCA plugin install ianwelerson.strukt-editor
```

Orca asks you to approve the catalog once. Then, for each plugin, it lists the access it asks for and prints a fingerprint. Read the list, then approve it in Orca, or run the same install again with `--approve <fingerprint>`. The plugins also show in Orca's **Settings › Plugins**. The [reference](reference.md#strukt) lists every plugin's access.

## Update them

`$ORCA plugin update` installs the newest release of each one. With plugin auto-update on, Orca does it for you, unless a release asks for new access: you approve that one yourself, and its changelog says what is new.

## Remove them

`$ORCA plugin uninstall ianwelerson.strukt` removes one, with its approval and settings. Its data folder stays (see [Troubleshooting](troubleshooting.md#data-folders)) until you delete it. `$ORCA plugin catalog list` shows the catalog's id, and `$ORCA plugin catalog rm <id>` removes the catalog.

## From source

To work on the plugins, load them from a clone of this repo as development folders. You need Node 26 and pnpm 12 to build them.

```bash
git clone https://github.com/ianwelerson/strukt.git
cd strukt
pnpm install
pnpm orca:build                 # builds all three into plugins/orca/<plugin>/dist
$ORCA plugin dev load plugins/orca/strukt
$ORCA plugin dev load plugins/orca/dashboards
$ORCA plugin dev load plugins/orca/editor
```

Approve each one in Orca, or with `$ORCA plugin dev reload plugins/orca/strukt --approve <fingerprint>`. A development folder goes back to waiting for approval after its files change. Check that the access list is the same, then approve it again. To update, pull, run `pnpm install && pnpm orca:build` and `$ORCA plugin dev reload`. `$ORCA plugin dev unload plugins/orca/strukt` removes one.

Use either the catalog or a development folder for a plugin, not both: they are the same plugin, and two copies would run two engines on the same data.
