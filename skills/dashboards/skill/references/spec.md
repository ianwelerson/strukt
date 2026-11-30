# The dashboard spec (v1)

A dashboard is `.strukt/dashboards/<id>.json` in the repo. It is declarative: nothing in it runs as code, and it never holds secrets or fetched data. `spec.schema.json` next to this file is the full schema.

```json
{
  "version": 1,
  "id": "ops",
  "title": "Production",
  "description": "Deploys and errors",
  "refresh": "5m",
  "vars": { "range": "7d" },
  "controls": [{ "kind": "range", "var": "range", "options": ["24h", "7d", "30d"] }],
  "sources": {
    "issues": {
      "server": "linear",
      "tool": "list_issues",
      "args": { "assignee": "me", "updatedAt": "{{now-var.range}}" },
      "read": { "from": "text-json", "path": "$.issues" },
      "link": "url"
    }
  },
  "widgets": [
    {
      "id": "open",
      "type": "stat",
      "x": 0,
      "y": 0,
      "w": 3,
      "h": 2,
      "data": { "source": "issues", "reduce": { "op": "count", "as": "value" } },
      "props": { "label": "Assigned to me" }
    }
  ]
}
```

## Top level

- `id`: lowercase letters, digits and dashes. `title` up to 80 characters, `description` up to 300.
- `refresh`: `1m` to `24h`, `5m` by default. A source may set its own.
- `vars`: values for `{{var.name}}` in arguments and widget filters.
- `controls`: up to 4, shown above the widgets. A `range` control offers spans (`24h`, `7d`) for a var used as `{{now-var.range}}`. A `filter` control offers values for a var used as `{{var.status}}` or as a filter value `"{{var.status}}"`. "All" (empty) is always offered and keeps every row.

## Sources

Up to 12. Each is one exact call:

- `server`: the server's id. The skill maps it to a connector, outside the spec.
- `tool`: a read-only tool of that server. A published page reads tools only, never resources.
- `args`: the exact arguments. Strings may hold only `{{now}}`, `{{now-7d}}` (`m`, `h`, `d`, `w`), `{{now-var.range}}`, `{{var.name}}` and `{{env.Name.url}}` (`.name`, `.branch`). A page fills time templates per hour.
- `read`: how the result becomes rows.
  - `{ "from": "structured", "path": "$.rows" }`: the tool's structured content.
  - `{ "from": "text-json", "path": "$.issues" }`: JSON in the text.
  - `{ "from": "text-pattern", "pattern": "^- (?<name>\\w+): (?<n>\\d+)$" }`: each match a row of its named groups. No backreferences or lookarounds.
  - `{ "from": "model", "fields": ["name", "n"] }`: Claude reads the text into rows of these fields. It uses the viewer's plan on every changed result. Last resort, with the developer's yes.
  - Paths: `$`, `$.a.b`, `$.items[*]`, `$.items[0]`.
- `fields`: renames, `{ "at": "createdAt" }`. Dotted paths read nested fields.
- `link`: the field with each item's URL, or a template `https://host/items/{{id}}`. Only http(s) links are kept, and a page opens only https ones.
- `refresh`: this source's own refresh.
- `keep`: `30d` keeps each refresh's rows that long, for tools that only answer "now". Each row gets `_at`.

At most 1,000 rows per source. With more, the latest are kept when the rows have a time field.

## Widget data

A widget's `data` picks rows and shapes them, in this order:

1. `source` (one source), or `merge` (2 to 4 sources on one time axis, or one source at two times with `as`, each row tagged in `_source`). `join` adds fields from another source's rows with an equal key.
2. `filter`: `{ "state": "ERROR" }`, `{ "state": { "in": ["a", "b"] } }`, `{ "n": { "gte": 3 } }`, or a var `"{{var.status}}"`.
3. Grouping, when the data has `bucket`, `groupBy`, `reduce` or `ratio`: one row per group. A `bucket` (`{ "field": "createdAt", "by": "day" }`, also `hour`, `week`, `month`) names its key after its size (`day`) and fills empty buckets. A `reduce` is `count`, `sum`, `avg`, `min`, `max`, `median`, `latest` or `first` over a field, named by its `as`. A lone reduction is also `value`, which stat and progress read by default. `ratio` gives 0 to 1.
4. `sort` (`{ "field": "createdAt", "dir": "desc" }`), then `limit`.

`text` and `section` widgets take no data.

## Layout

12 columns. `x` 0 to 11, `y` a row, `w` 1 to 12 wide, `h` 1 to 8 tall. Widgets never overlap, and `x + w` is at most 12. Narrow windows stack them.

## Checks

The spec refuses argument values and names that look like secrets, unknown templates, overlapping widgets and widgets over a source that doesn't exist. `scripts/check-spec.mjs` runs every check and the page's own: each server has a connector, each tool is a read, and `{{env.*}}` values are set.
