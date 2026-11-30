# Strukt Dashboards (skill)

Publishes a repo's `.strukt/dashboards/<id>.json` as a private Claude artifact that runs Strukt's dashboard engine and the UI kit's widgets, reads each source through the viewer's connectors and installs as a desktop app. Part of [Strukt Skills](../README.md).

Guide: [Strukt Dashboards](../../docs/user/skills/dashboards.md).

| Where          | What                                                                                                  |
| -------------- | ----------------------------------------------------------------------------------------------------- |
| `skill/`       | `SKILL.md` and the written references. The build adds `references/widgets.md` and `spec.schema.json`  |
| `src/page/`    | The page: live sources (`live.ts`), connector errors (`problems.ts`), the header and grid (`App.tsx`) |
| `src/scripts/` | `check-spec`, `build-page`, `local-state` and `repo-config`, bundled into `scripts/*.mjs`             |
| `build.mjs`    | Builds `dist/dashboards/`, the folder that ships                                                      |
| `tests/`       | The page in jsdom with a fake connector, errors, escaping, watches, checks and the build              |

```bash
pnpm --filter @strukt/skills-dashboards build
pnpm --filter @strukt/skills-dashboards test
```
