# 0041: Dashboard suggestions, one view per piece of data

Status: accepted on 10 November 2026. Amends D18.6 and D18.7. The number is the next free one when this lands; renumber if another ADR took it.

## Decision

1. **Survey before offering.** The dashboard builder reads every tool of the servers a dashboard uses (`dashboardBuilder.survey`), groups the read tools by what they read, and samples the read-only ones that need no arguments, at most 16 per survey so it stays inside a server's rate cap. Tools that need arguments, unmarked lookups and help tools are listed without a call. Tools that can change things are left out.
2. **One view per piece of data.** Each sampled source gets one suggested view: one number as a stat, a measure over time as a line, things with a state as a status list, events as a list, amounts by category as bars, the rest as a table. A proposed dashboard or change with two widgets over the same calls, filter and fields is refused before you see it. A widget may say `repeat: true` when you asked to see the data a second way.
3. **Comparisons are their own views.** The builder suggests up to four comparisons from the sampled data: problems against work (incidents vs issues opened), changes against problems or work (deploys vs incidents), one source's opened vs closed, and one source split by its state (sent vs bounced). A merge part can name itself with `as`, so one source can be compared with itself at two times. Lines and bars name each series with `group.labels`.
4. **Cards fit their content.** Grid rows size to what is in them and a widget stretches to the bottom of the widgets beside it. Only charts take `h` as a height.
5. **Data at once.** A dashboard you confirm shows the rows its card was sampled with (kept in memory for 30 minutes, never written to the spec), then refreshes in the background. A dashboard that opens with no data and confirmed calls fetches once.

## Why

- Dashboards built from a server showed only a few of its tools, and some showed the same data twice. Reading every tool and picking one view per dataset covers more of what a server offers without clutter.
- The data layer could already compare sources (`merge`, `bucket`, `groupBy`), but nothing suggested it and one source couldn't be compared with itself.
- Fixed row heights left empty space inside and under short cards. A new dashboard waited up to a minute for the housekeeping tick.

## Consequences

- One more read-only tool for the chat. A survey makes up to 16 read-only calls, each one recorded like a sample.
- The duplicate check is by data, not by widget kind: a count, its items and its series over time are different data and can sit together.
- Series three and four carry a dash or stripe as well as a color, because the theme's purple and cyan sit close for some color vision.
