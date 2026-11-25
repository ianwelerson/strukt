# Install

The plugins aren't listed in Orca's directory yet. Until they are, you load them from a clone of this repo as development folders. Each one is separate: load the ones you want.

## What you need

- Orca 1.4.259 or later, on macOS.
- Node 26 and pnpm 12, to build the plugins.

## Load them

```bash
git clone https://github.com/ianwelerson/strukt.git
cd strukt
pnpm install
pnpm orca:build                 # builds all three into plugins/orca/<plugin>/dist
ORCA=/Applications/Orca.app/Contents/Resources/bin/orca
$ORCA plugin dev load plugins/orca/engine
$ORCA plugin dev load plugins/orca/dashboards
$ORCA plugin dev load plugins/orca/editor
```

Orca lists the access each plugin asks for and prints a fingerprint. Read the list, then approve it in Orca, or with `$ORCA plugin dev reload plugins/orca/engine --approve <fingerprint>`. The [reference](reference.md#strukt-engine) lists every plugin's access.

## Update them

Pull, build again and reload:

```bash
git pull && pnpm install && pnpm orca:build
$ORCA plugin dev reload
```

A development folder goes back to waiting for approval after its files change. Check that the access list is the same, then approve it again. A plugin that asks for new access says so in its changelog.

## Remove them

`$ORCA plugin dev unload plugins/orca/engine` removes one. Its data folder stays (see [Troubleshooting](troubleshooting.md#data-folders)) until you delete it.
