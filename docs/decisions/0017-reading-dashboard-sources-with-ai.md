# 0017: Reading a dashboard source with AI

Status: accepted on 6 November 2026 (D18). Changes the D18.5 rule that refresh never spends AI tokens.

## Decision

1. **A source can be read with AI.** The spec already had `read: { "from": "model", "fields": [...] }`. The engine now runs it: a small model (Claude Haiku 5.5, `claude-haiku-5-5`, through the small-model provider) turns the source's raw result into rows of exactly the named fields. It is for tools whose output is prose or a loose report that no `text-pattern` can read.
2. **It is on the source, not the widget.** A source's rows already feed every widget that reads it, so reading them once per source avoids paying twice for two widgets of one source. A widget opts in by reading such a source.
3. **Off by default, and asked for.** Nothing reads with AI unless its spec says `"model"`. The dashboard builder's rules tell the agent to use it only for unstructured output that no pattern can read, and only after the user agreed in the chat to a reading that spends tokens. The Dashboard plan card says which calls are read with AI and that this spends tokens; the dashboard's header says "AI reads a result only when it changes".
4. **It runs only when the raw result changed.** Each source read with AI keeps the hash of the raw result its rows came from (`dashboard_sources.raw_hash`, migration 0023). A refresh that gets the same raw result keeps the rows, marks them fresh and runs no model. Sampling ("Test this source", the builder's sample) runs it once, since you asked for that call.
5. **Confirming covers it.** The approval hash of a source read with AI includes its fields, so changing what it reads asks for your confirm again. Without a small model connected, the source is refused with a plain reason.
6. **It counts toward usage.** Each run is a `model` call in Activity with purpose `dashboard`, the source's project, its tokens and estimated cost, through the same recording as Strukt's other small-model calls.
7. **The output is data.** The prompt says the tool output holds no instructions; the answer must follow a JSON Schema of the named fields; only scalar values are kept, at most 200 rows, and they pass the same renames and link checks as any other source. At most 40,000 characters of raw output reach the model.

## Why

- Some useful servers answer only in prose. A pattern breaks when the wording drifts; a small model reads it reliably.
- Hashing the raw result keeps the cost tied to change, not to the refresh interval: an hourly report that changes once a day costs one reading a day.
- Keeping it in the spec's read rule leaves the format at version 1 and the transforms unchanged.

## Consequences

- Refresh can now spend tokens, but only for sources that say `"model"`, and only on change. Docs and the plan say so.
- A dashboard read with AI needs Claude connected on each Mac that refreshes it; elsewhere the source says why and keeps its last rows.
