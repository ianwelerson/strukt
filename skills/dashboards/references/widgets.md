# Widgets

Generated from Strukt’s widget catalog. Each kind, when to pick it, the rows it draws from and an example as a spec writes it.

## Layout

Widgets sit on a 12-column grid at x (column, 0 to 11) and y (row), w columns wide and h rows tall. Widgets never overlap; narrow windows stack them.

A dashboard has at most 12 sources and 48 widgets.

## Row fields the engine fills in

- `_link`: The item’s URL, from the source’s link. Only http(s) URLs are kept.
- `_source`: The source id a row came from (set by merge).
- `_at`: When the refresh fetched the row (ISO time), for sources that keep their values.

## Stat (`stat`)

One number that matters, with its change, a trend and an optional link.

- Use it for: A count, rate or total people check at a glance: failed deploys, uptime, open incidents.
- Rows: the first row. The first row: the value field, optionally a previous value, an array of numbers for the trend and a note.
- Size: 3 wide and 1 tall by default, at least 2 wide.

```json
{
  "id": "example-stat",
  "type": "stat",
  "x": 0,
  "y": 0,
  "w": 3,
  "h": 1,
  "data": {
    "source": "example",
    "reduce": "count"
  },
  "props": {
    "label": "Deploys, 14 days",
    "value": "value",
    "previous": "before",
    "format": "number",
    "good": "high",
    "spark": "perDay",
    "link": "https://example.com/deployments"
  }
}
```

<details><summary>Props as JSON Schema</summary>

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "label": {
      "type": "string",
      "minLength": 1,
      "maxLength": 80,
      "description": "The widget title, in plain words: \"Failed deploys, 7 days\"."
    },
    "value": {
      "default": "value",
      "description": "The field holding the number. The first row is used.",
      "type": "string",
      "maxLength": 120,
      "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$"
    },
    "previous": {
      "description": "A field with the previous window’s number; shows the change.",
      "type": "string",
      "maxLength": 120,
      "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$"
    },
    "unit": {
      "description": "Shown after the number: \"%\", \"ms\".",
      "type": "string",
      "minLength": 1,
      "maxLength": 12
    },
    "format": {
      "default": "number",
      "type": "string",
      "enum": [
        "number",
        "percent",
        "ratio",
        "duration",
        "money",
        "bytes",
        "text"
      ],
      "description": "number: 1,284. percent: the value is already in percent (99.96 → 99.96%). ratio: 0 to 1 shown as percent. duration: milliseconds shown as 1m 52s. money: an amount in `currency`. bytes: 1.2 MB. text: shown as is."
    },
    "currency": {
      "description": "ISO 4217 code for money values. Defaults to USD.",
      "type": "string",
      "pattern": "^[A-Z]{3}$"
    },
    "good": {
      "description": "Whether a rise is good (high) or bad (low); colors the change. Leave out when neither.",
      "type": "string",
      "enum": [
        "high",
        "low"
      ]
    },
    "spark": {
      "description": "A field holding an array of numbers, drawn as a trend under the value.",
      "type": "string",
      "maxLength": 120,
      "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$"
    },
    "note": {
      "description": "A field with a short line under the value: \"2 on staging\".",
      "type": "string",
      "maxLength": 120,
      "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$"
    },
    "link": {
      "description": "One http(s) URL the stat opens: the list it counts.",
      "type": "string",
      "maxLength": 2000
    },
    "empty": {
      "description": "What the widget says when there are no rows: \"No deploys in the last 7 days\".",
      "type": "string",
      "minLength": 1,
      "maxLength": 120
    }
  },
  "required": [
    "label"
  ],
  "additionalProperties": false
}
```

</details>

## Line (`line`)

Change over time, up to four series.

- Use it for: A measure over days or hours: build time, response time, cost per day. Also comparisons: several sources counted per day on one axis (merge, group by _source, with group.labels).
- Rows: every row. One row per point, in time order: the time field and a numeric field per series (or a group field and one value).
- Size: 6 wide and 2 tall by default, at least 4 wide.

```json
{
  "id": "example-line",
  "type": "line",
  "x": 0,
  "y": 0,
  "w": 6,
  "h": 2,
  "data": {
    "source": "example",
    "bucket": {
      "field": "at",
      "by": "day"
    }
  },
  "props": {
    "label": "Build time, median per day",
    "x": "day",
    "series": [
      {
        "field": "web",
        "label": "web"
      },
      {
        "field": "api",
        "label": "api"
      }
    ],
    "yFormat": "duration"
  }
}
```

<details><summary>Props as JSON Schema</summary>

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "label": {
      "type": "string",
      "minLength": 1,
      "maxLength": 80,
      "description": "The widget title, in plain words: \"Failed deploys, 7 days\"."
    },
    "x": {
      "type": "string",
      "maxLength": 120,
      "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$",
      "description": "The time field (ISO date or epoch ms) on the horizontal axis, one row per point."
    },
    "series": {
      "minItems": 1,
      "maxItems": 4,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "field": {
            "type": "string",
            "maxLength": 120,
            "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$",
            "description": "The numeric field this series plots."
          },
          "label": {
            "type": "string",
            "minLength": 1,
            "maxLength": 40,
            "description": "The legend name."
          }
        },
        "required": [
          "field",
          "label"
        ],
        "additionalProperties": false
      }
    },
    "group": {
      "type": "object",
      "properties": {
        "by": {
          "type": "string",
          "maxLength": 120,
          "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$",
          "description": "Rows are split into one series per value of this field (at most 4)."
        },
        "y": {
          "type": "string",
          "maxLength": 120,
          "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$",
          "description": "The numeric field plotted for each group."
        },
        "labels": {
          "description": "Legend names for group values: { \"incidents\": \"Incidents\", \"issues\": \"Issues opened\" }. Unlisted values show as they are.",
          "type": "object",
          "propertyNames": {
            "type": "string",
            "maxLength": 200
          },
          "additionalProperties": {
            "type": "string",
            "minLength": 1,
            "maxLength": 40
          }
        }
      },
      "required": [
        "by",
        "y"
      ],
      "additionalProperties": false,
      "description": "One series per value of a field, instead of naming series."
    },
    "area": {
      "default": false,
      "description": "Fill under a single series.",
      "type": "boolean"
    },
    "yFormat": {
      "default": "number",
      "type": "string",
      "enum": [
        "number",
        "percent",
        "ratio",
        "duration",
        "money",
        "bytes",
        "text"
      ],
      "description": "number: 1,284. percent: the value is already in percent (99.96 → 99.96%). ratio: 0 to 1 shown as percent. duration: milliseconds shown as 1m 52s. money: an amount in `currency`. bytes: 1.2 MB. text: shown as is."
    },
    "currency": {
      "description": "ISO 4217 code for money values. Defaults to USD.",
      "type": "string",
      "pattern": "^[A-Z]{3}$"
    },
    "markers": {
      "default": false,
      "description": "Dots on each point; for few points.",
      "type": "boolean"
    },
    "empty": {
      "description": "What the widget says when there are no rows: \"No deploys in the last 7 days\".",
      "type": "string",
      "minLength": 1,
      "maxLength": 120
    }
  },
  "required": [
    "label",
    "x"
  ],
  "additionalProperties": false
}
```

</details>

## Bar (`bar`)

Amounts by category or time, stacked or side by side.

- Use it for: Comparing amounts: deploys per day, tickets per state, emails per week.
- Rows: every row. One row per bar: the category or bucket field and a numeric field per series (or a group field and one value).
- Size: 6 wide and 2 tall by default, at least 3 wide.

```json
{
  "id": "example-bar",
  "type": "bar",
  "x": 0,
  "y": 0,
  "w": 6,
  "h": 2,
  "data": {
    "source": "example",
    "bucket": {
      "field": "at",
      "by": "day"
    },
    "reduce": "count"
  },
  "props": {
    "label": "Deploys per day",
    "x": "day",
    "series": [
      {
        "field": "count",
        "label": "Deploys"
      }
    ]
  }
}
```

<details><summary>Props as JSON Schema</summary>

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "label": {
      "type": "string",
      "minLength": 1,
      "maxLength": 80,
      "description": "The widget title, in plain words: \"Failed deploys, 7 days\"."
    },
    "x": {
      "type": "string",
      "maxLength": 120,
      "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$",
      "description": "The category or time bucket of each bar, one row per bar."
    },
    "series": {
      "minItems": 1,
      "maxItems": 4,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "field": {
            "type": "string",
            "maxLength": 120,
            "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$",
            "description": "The numeric field this series plots."
          },
          "label": {
            "type": "string",
            "minLength": 1,
            "maxLength": 40,
            "description": "The legend name."
          }
        },
        "required": [
          "field",
          "label"
        ],
        "additionalProperties": false
      }
    },
    "group": {
      "type": "object",
      "properties": {
        "by": {
          "type": "string",
          "maxLength": 120,
          "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$",
          "description": "Rows are split into one series per value of this field (at most 4)."
        },
        "y": {
          "type": "string",
          "maxLength": 120,
          "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$",
          "description": "The numeric field plotted for each group."
        },
        "labels": {
          "description": "Legend names for group values: { \"incidents\": \"Incidents\", \"issues\": \"Issues opened\" }. Unlisted values show as they are.",
          "type": "object",
          "propertyNames": {
            "type": "string",
            "maxLength": 200
          },
          "additionalProperties": {
            "type": "string",
            "minLength": 1,
            "maxLength": 40
          }
        }
      },
      "required": [
        "by",
        "y"
      ],
      "additionalProperties": false,
      "description": "One series per value of a field, instead of naming series."
    },
    "stacked": {
      "default": true,
      "description": "Stack series in one column; false puts them side by side.",
      "type": "boolean"
    },
    "horizontal": {
      "default": false,
      "description": "Bars run left to right; for long category names.",
      "type": "boolean"
    },
    "yFormat": {
      "default": "number",
      "type": "string",
      "enum": [
        "number",
        "percent",
        "ratio",
        "duration",
        "money",
        "bytes",
        "text"
      ],
      "description": "number: 1,284. percent: the value is already in percent (99.96 → 99.96%). ratio: 0 to 1 shown as percent. duration: milliseconds shown as 1m 52s. money: an amount in `currency`. bytes: 1.2 MB. text: shown as is."
    },
    "currency": {
      "description": "ISO 4217 code for money values. Defaults to USD.",
      "type": "string",
      "pattern": "^[A-Z]{3}$"
    },
    "empty": {
      "description": "What the widget says when there are no rows: \"No deploys in the last 7 days\".",
      "type": "string",
      "minLength": 1,
      "maxLength": 120
    }
  },
  "required": [
    "label",
    "x"
  ],
  "additionalProperties": false
}
```

</details>

## Sparkline (`sparkline`)

A small trend without axes.

- Use it for: The shape of a measure in a narrow spot, next to other widgets.
- Rows: every row. One row per point, in time order, with a numeric field.
- Size: 3 wide and 1 tall by default, at least 2 wide.

```json
{
  "id": "example-sparkline",
  "type": "sparkline",
  "x": 0,
  "y": 0,
  "w": 3,
  "h": 1,
  "data": {
    "source": "example",
    "bucket": {
      "field": "at",
      "by": "day"
    },
    "reduce": "count"
  },
  "props": {
    "label": "Signups per day",
    "value": "count"
  }
}
```

<details><summary>Props as JSON Schema</summary>

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "label": {
      "type": "string",
      "minLength": 1,
      "maxLength": 80,
      "description": "The widget title, in plain words: \"Failed deploys, 7 days\"."
    },
    "value": {
      "default": "value",
      "description": "The numeric field of each row; rows in time order.",
      "type": "string",
      "maxLength": 120,
      "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$"
    },
    "format": {
      "default": "number",
      "type": "string",
      "enum": [
        "number",
        "percent",
        "ratio",
        "duration",
        "money",
        "bytes",
        "text"
      ],
      "description": "number: 1,284. percent: the value is already in percent (99.96 → 99.96%). ratio: 0 to 1 shown as percent. duration: milliseconds shown as 1m 52s. money: an amount in `currency`. bytes: 1.2 MB. text: shown as is."
    },
    "currency": {
      "description": "ISO 4217 code for money values. Defaults to USD.",
      "type": "string",
      "pattern": "^[A-Z]{3}$"
    },
    "empty": {
      "description": "What the widget says when there are no rows: \"No deploys in the last 7 days\".",
      "type": "string",
      "minLength": 1,
      "maxLength": 120
    }
  },
  "required": [
    "label"
  ],
  "additionalProperties": false
}
```

</details>

## Table (`table`)

Rows with chosen columns and formats.

- Use it for: Items with several values to compare: apps with deploys, failures and uptime.
- Rows: every row. One row per item with a field per column; the link field holds the item’s URL.
- Size: 12 wide and 2 tall by default, at least 4 wide.

```json
{
  "id": "example-table",
  "type": "table",
  "x": 0,
  "y": 0,
  "w": 12,
  "h": 2,
  "data": {
    "source": "example",
    "groupBy": "app"
  },
  "props": {
    "label": "This week by app",
    "columns": [
      {
        "field": "app",
        "label": "App"
      },
      {
        "field": "deploys",
        "label": "Deploys",
        "format": "number"
      },
      {
        "field": "uptime",
        "label": "Uptime",
        "format": "percent"
      },
      {
        "field": "state",
        "label": "State",
        "status": true
      }
    ]
  }
}
```

<details><summary>Props as JSON Schema</summary>

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "label": {
      "type": "string",
      "minLength": 1,
      "maxLength": 80,
      "description": "The widget title, in plain words: \"Failed deploys, 7 days\"."
    },
    "columns": {
      "minItems": 1,
      "maxItems": 8,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "field": {
            "type": "string",
            "maxLength": 120,
            "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$"
          },
          "label": {
            "type": "string",
            "minLength": 1,
            "maxLength": 40
          },
          "format": {
            "default": "text",
            "type": "string",
            "enum": [
              "number",
              "percent",
              "ratio",
              "duration",
              "money",
              "bytes",
              "text"
            ],
            "description": "number: 1,284. percent: the value is already in percent (99.96 → 99.96%). ratio: 0 to 1 shown as percent. duration: milliseconds shown as 1m 52s. money: an amount in `currency`. bytes: 1.2 MB. text: shown as is."
          },
          "status": {
            "default": false,
            "description": "Show this column as a status pill (tone from `statusMap`).",
            "type": "boolean"
          }
        },
        "required": [
          "field",
          "label"
        ],
        "additionalProperties": false
      }
    },
    "statusMap": {
      "type": "object",
      "propertyNames": {
        "type": "string",
        "minLength": 1,
        "maxLength": 60
      },
      "additionalProperties": {
        "type": "string",
        "enum": [
          "ok",
          "warn",
          "bad",
          "run",
          "off",
          "unknown"
        ]
      },
      "description": "State value → ok, warn, bad, run (in progress), off (paused) or unknown. Unlisted values use common defaults."
    },
    "currency": {
      "description": "ISO 4217 code for money values. Defaults to USD.",
      "type": "string",
      "pattern": "^[A-Z]{3}$"
    },
    "sort": {
      "type": "object",
      "properties": {
        "field": {
          "type": "string",
          "maxLength": 120,
          "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$"
        },
        "dir": {
          "default": "desc",
          "type": "string",
          "enum": [
            "asc",
            "desc"
          ]
        }
      },
      "required": [
        "field"
      ],
      "additionalProperties": false
    },
    "limit": {
      "default": 10,
      "description": "The most rows shown.",
      "type": "integer",
      "minimum": 1,
      "maximum": 100
    },
    "link": {
      "default": "_link",
      "description": "The field holding each item’s URL. Defaults to the source’s link. Only http(s) URLs become links.",
      "type": "string",
      "maxLength": 120,
      "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$"
    },
    "empty": {
      "description": "What the widget says when there are no rows: \"No deploys in the last 7 days\".",
      "type": "string",
      "minLength": 1,
      "maxLength": 120
    }
  },
  "required": [
    "label",
    "columns"
  ],
  "additionalProperties": false
}
```

</details>

## List (`list`)

A feed with title, meta, status and age.

- Use it for: Latest things: deploys, open incidents, new tickets.
- Rows: every row. One row per item, newest first: a title, optional meta, state and time fields, and the link field.
- Size: 5 wide and 2 tall by default, at least 3 wide.

```json
{
  "id": "example-list",
  "type": "list",
  "x": 0,
  "y": 0,
  "w": 5,
  "h": 2,
  "data": {
    "source": "example",
    "sort": {
      "field": "at",
      "dir": "desc"
    },
    "limit": 5
  },
  "props": {
    "label": "Latest deploys",
    "title": "name",
    "meta": "commit",
    "status": "state",
    "time": "at"
  }
}
```

<details><summary>Props as JSON Schema</summary>

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "label": {
      "type": "string",
      "minLength": 1,
      "maxLength": 80,
      "description": "The widget title, in plain words: \"Failed deploys, 7 days\"."
    },
    "title": {
      "type": "string",
      "maxLength": 120,
      "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$",
      "description": "The item’s main line."
    },
    "meta": {
      "description": "A second line: branch, commit, who.",
      "type": "string",
      "maxLength": 120,
      "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$"
    },
    "status": {
      "description": "A state field shown as a pill.",
      "type": "string",
      "maxLength": 120,
      "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$"
    },
    "statusMap": {
      "type": "object",
      "propertyNames": {
        "type": "string",
        "minLength": 1,
        "maxLength": 60
      },
      "additionalProperties": {
        "type": "string",
        "enum": [
          "ok",
          "warn",
          "bad",
          "run",
          "off",
          "unknown"
        ]
      },
      "description": "State value → ok, warn, bad, run (in progress), off (paused) or unknown. Unlisted values use common defaults."
    },
    "time": {
      "description": "A time field shown as an age (12m, 3h).",
      "type": "string",
      "maxLength": 120,
      "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$"
    },
    "link": {
      "default": "_link",
      "description": "The field holding each item’s URL. Defaults to the source’s link. Only http(s) URLs become links.",
      "type": "string",
      "maxLength": 120,
      "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$"
    },
    "limit": {
      "default": 5,
      "description": "The most rows shown.",
      "type": "integer",
      "minimum": 1,
      "maximum": 100
    },
    "empty": {
      "description": "What the widget says when there are no rows: \"No deploys in the last 7 days\".",
      "type": "string",
      "minLength": 1,
      "maxLength": 120
    }
  },
  "required": [
    "label",
    "title"
  ],
  "additionalProperties": false
}
```

</details>

## Status (`status`)

Health at a glance: ok, warning, bad or unknown.

- Use it for: Whether services, monitors or environments are up right now.
- Rows: every row. One row per thing: a name, a state and optionally a short value.
- Size: 4 wide and 2 tall by default, at least 3 wide.

```json
{
  "id": "example-status",
  "type": "status",
  "x": 0,
  "y": 0,
  "w": 4,
  "h": 2,
  "data": {
    "source": "example"
  },
  "props": {
    "label": "Monitors",
    "name": "name",
    "state": "status",
    "value": "uptime",
    "valueFormat": "percent",
    "statusMap": {
      "up": "ok",
      "slow": "warn",
      "down": "bad",
      "paused": "off"
    }
  }
}
```

<details><summary>Props as JSON Schema</summary>

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "label": {
      "type": "string",
      "minLength": 1,
      "maxLength": 80,
      "description": "The widget title, in plain words: \"Failed deploys, 7 days\"."
    },
    "name": {
      "default": "name",
      "description": "What each row is: a service, a monitor.",
      "type": "string",
      "maxLength": 120,
      "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$"
    },
    "state": {
      "default": "state",
      "description": "Its state, mapped to a tone.",
      "type": "string",
      "maxLength": 120,
      "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$"
    },
    "value": {
      "description": "A short value beside it: 99.98%, 12m.",
      "type": "string",
      "maxLength": 120,
      "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$"
    },
    "valueFormat": {
      "default": "text",
      "type": "string",
      "enum": [
        "number",
        "percent",
        "ratio",
        "duration",
        "money",
        "bytes",
        "text"
      ],
      "description": "number: 1,284. percent: the value is already in percent (99.96 → 99.96%). ratio: 0 to 1 shown as percent. duration: milliseconds shown as 1m 52s. money: an amount in `currency`. bytes: 1.2 MB. text: shown as is."
    },
    "statusMap": {
      "type": "object",
      "propertyNames": {
        "type": "string",
        "minLength": 1,
        "maxLength": 60
      },
      "additionalProperties": {
        "type": "string",
        "enum": [
          "ok",
          "warn",
          "bad",
          "run",
          "off",
          "unknown"
        ]
      },
      "description": "State value → ok, warn, bad, run (in progress), off (paused) or unknown. Unlisted values use common defaults."
    },
    "link": {
      "default": "_link",
      "description": "The field holding each item’s URL. Defaults to the source’s link. Only http(s) URLs become links.",
      "type": "string",
      "maxLength": 120,
      "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$"
    },
    "limit": {
      "default": 8,
      "description": "The most rows shown.",
      "type": "integer",
      "minimum": 1,
      "maximum": 100
    },
    "empty": {
      "description": "What the widget says when there are no rows: \"No deploys in the last 7 days\".",
      "type": "string",
      "minLength": 1,
      "maxLength": 120
    }
  },
  "required": [
    "label"
  ],
  "additionalProperties": false
}
```

</details>

## Progress (`progress`)

Use against a limit, with a warning mark.

- Use it for: Quotas and budgets: emails this month, build minutes, spend.
- Rows: the first row. The first row: the amount used, and the limit when the service reports it.
- Size: 3 wide and 1 tall by default, at least 2 wide.

```json
{
  "id": "example-progress",
  "type": "progress",
  "x": 0,
  "y": 0,
  "w": 3,
  "h": 1,
  "data": {
    "source": "example"
  },
  "props": {
    "label": "Emails this month",
    "value": "sent",
    "max": 50000,
    "unit": "emails",
    "note": "resets"
  }
}
```

<details><summary>Props as JSON Schema</summary>

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "label": {
      "type": "string",
      "minLength": 1,
      "maxLength": 80,
      "description": "The widget title, in plain words: \"Failed deploys, 7 days\"."
    },
    "value": {
      "default": "value",
      "description": "The amount used. The first row is used.",
      "type": "string",
      "maxLength": 120,
      "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$"
    },
    "max": {
      "description": "The limit, when it is fixed.",
      "type": "number",
      "exclusiveMinimum": 0
    },
    "maxField": {
      "description": "A field holding the limit, when the service reports it.",
      "type": "string",
      "maxLength": 120,
      "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$"
    },
    "format": {
      "default": "number",
      "type": "string",
      "enum": [
        "number",
        "percent",
        "ratio",
        "duration",
        "money",
        "bytes",
        "text"
      ],
      "description": "number: 1,284. percent: the value is already in percent (99.96 → 99.96%). ratio: 0 to 1 shown as percent. duration: milliseconds shown as 1m 52s. money: an amount in `currency`. bytes: 1.2 MB. text: shown as is."
    },
    "currency": {
      "description": "ISO 4217 code for money values. Defaults to USD.",
      "type": "string",
      "pattern": "^[A-Z]{3}$"
    },
    "unit": {
      "description": "What is counted: \"emails\".",
      "type": "string",
      "minLength": 1,
      "maxLength": 20
    },
    "warn": {
      "default": 80,
      "description": "Percent of the limit that turns the bar to warning.",
      "type": "number",
      "minimum": 1,
      "maximum": 100
    },
    "note": {
      "description": "A field with a short line under the bar: \"Resets 1 Dec\".",
      "type": "string",
      "maxLength": 120,
      "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$"
    },
    "empty": {
      "description": "What the widget says when there are no rows: \"No deploys in the last 7 days\".",
      "type": "string",
      "minLength": 1,
      "maxLength": 120
    }
  },
  "required": [
    "label"
  ],
  "additionalProperties": false
}
```

</details>

## Timeline (`timeline`)

Events from several sources on one time axis.

- Use it for: When things happened next to each other: deploys and incidents.
- Rows: every row. One row per event: a time, optionally an end, a title, the kind (the source in _source by default) and the link field.
- Size: 12 wide and 1 tall by default, at least 6 wide.

```json
{
  "id": "example-timeline",
  "type": "timeline",
  "x": 0,
  "y": 0,
  "w": 12,
  "h": 1,
  "data": {
    "merge": [
      {
        "source": "example",
        "time": "at"
      },
      {
        "source": "incidents",
        "time": "started"
      }
    ]
  },
  "props": {
    "label": "Deploys and incidents, 7 days",
    "time": "time",
    "end": "end",
    "title": "title",
    "kinds": [
      {
        "value": "example",
        "label": "Deploy"
      },
      {
        "value": "incidents",
        "label": "Incident"
      }
    ]
  }
}
```

<details><summary>Props as JSON Schema</summary>

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "label": {
      "type": "string",
      "minLength": 1,
      "maxLength": 80,
      "description": "The widget title, in plain words: \"Failed deploys, 7 days\"."
    },
    "time": {
      "default": "time",
      "description": "When the event happened (ISO date or epoch ms).",
      "type": "string",
      "maxLength": 120,
      "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$"
    },
    "end": {
      "description": "When it ended, for events with a duration (incidents).",
      "type": "string",
      "maxLength": 120,
      "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$"
    },
    "title": {
      "default": "title",
      "description": "What the event was, shown on hover.",
      "type": "string",
      "maxLength": 120,
      "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$"
    },
    "kind": {
      "default": "_source",
      "description": "The field that sorts events into kinds. Defaults to the source.",
      "type": "string",
      "maxLength": 120,
      "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$"
    },
    "kinds": {
      "minItems": 1,
      "maxItems": 4,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "value": {
            "type": "string",
            "minLength": 1,
            "maxLength": 60
          },
          "label": {
            "type": "string",
            "minLength": 1,
            "maxLength": 40
          }
        },
        "required": [
          "value",
          "label"
        ],
        "additionalProperties": false
      },
      "description": "The kinds in legend order; each keeps its color. Events of other kinds are left out."
    },
    "link": {
      "default": "_link",
      "description": "The field holding each item’s URL. Defaults to the source’s link. Only http(s) URLs become links.",
      "type": "string",
      "maxLength": 120,
      "pattern": "^[A-Za-z_][\\w-]*(\\.[A-Za-z_][\\w-]*)*$"
    },
    "empty": {
      "description": "What the widget says when there are no rows: \"No deploys in the last 7 days\".",
      "type": "string",
      "minLength": 1,
      "maxLength": 120
    }
  },
  "required": [
    "label",
    "kinds"
  ],
  "additionalProperties": false
}
```

</details>

## Text (`text`)

Static notes for whoever opens the dashboard.

- Use it for: How to read the dashboard, or what to do when a number looks wrong.
- Rows: none, it shows what the spec says. No data: the markdown is in the spec.
- Size: 4 wide and 1 tall by default, at least 2 wide.

```json
{
  "id": "example-text",
  "type": "text",
  "x": 0,
  "y": 0,
  "w": 4,
  "h": 1,
  "props": {
    "label": "Read me",
    "markdown": "Production deploys from `main`. See the [runbook](https://example.com/runbook) before a hotfix."
  }
}
```

<details><summary>Props as JSON Schema</summary>

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "label": {
      "type": "string",
      "minLength": 1,
      "maxLength": 80,
      "description": "The widget title, in plain words: \"Failed deploys, 7 days\"."
    },
    "markdown": {
      "type": "string",
      "minLength": 1,
      "maxLength": 4000,
      "description": "Static notes. Paragraphs, lists, **bold**, *italic*, `code` and [links](https://…). No HTML."
    }
  },
  "required": [
    "markdown"
  ],
  "additionalProperties": false
}
```

</details>

## Section (`section`)

A titled divider that starts a group of widgets.

- Use it for: Splitting a long dashboard into parts: Deploys, Uptime, Email.
- Rows: none, it shows what the spec says. No data.
- Size: 12 wide and 1 tall by default, at least 12 wide.

```json
{
  "id": "example-section",
  "type": "section",
  "x": 0,
  "y": 0,
  "w": 12,
  "h": 1,
  "props": {
    "title": "Uptime",
    "note": "From the monitors on production"
  }
}
```

<details><summary>Props as JSON Schema</summary>

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "title": {
      "type": "string",
      "minLength": 1,
      "maxLength": 80
    },
    "note": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    }
  },
  "required": [
    "title"
  ],
  "additionalProperties": false
}
```

</details>
