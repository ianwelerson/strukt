# 0029: A range and filter bar on dashboards

Status: accepted on 8 November 2026, provisional (decision 13, option A, waiting for the owner). Adds to ADR 0017 and the spec of D18.1.

## Decision

1. **Controls in the spec.** A dashboard can declare up to four `controls`: a `range` (spans like `24h`, `7d`, `30d`) or a `filter` (named values, with All always offered first). Each is bound to a var the spec declares. The var's value in `vars` is the default everyone who opens the dashboard gets, so it is committed with the file.
2. **Where a control's value goes.** A range var is used in arguments as `{{now-var.range}}`. A filter var is used in arguments as `{{var.status}}`, or as a widget filter value `"{{var.status}}"`, where an empty value keeps every row. The spec refuses a control on an undeclared var, a default the control doesn't offer and `{{now-var.x}}` without a range control on `x`.
3. **Your choice stays on your Mac.** Changing a control saves your value in this Mac's database (`dashboard_views`, migration 0026) through `dashboards.setView`, never in the repo. Only values a control offers are kept. The engine refreshes with the spec's defaults and your choices.
4. **No new confirm.** Approvals hash a source's arguments as written, templates included, so a value a control offers doesn't need a new confirm. Each range is still its own call: identical calls are merged only when their ranges match.
5. **Change with AI edits defaults.** A change can set var defaults and replace the bar, and the change card names each changed default.

## Why

- Time periods and filters lived in arguments and transforms, which only Edit and Change with AI could reach. A bar makes them a click away without changing what is committed.
- Keeping each viewer's choice off the repo means a teammate's range never changes yours, and a commit never carries one.

## Consequences

- One new table and procedure (`dashboards.setView`, with its bridge entry, TUI key `g v` and generated docs).
- The number 0029 skips 0028, which is kept for API sources.
