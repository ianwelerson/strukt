# Strukt for Orca releases

Built plugins, one folder each, as Orca installs them, and `orca-catalog.json`, the Strukt catalog that lists every release. Made by `pnpm release:orca` from the source on `main`.

Install from the catalog:

```bash
orca plugin catalog add ianwelerson/strukt --ref release/orca
orca plugin install ianwelerson.strukt
orca plugin install ianwelerson.strukt-dashboards
orca plugin install ianwelerson.strukt-editor
```
