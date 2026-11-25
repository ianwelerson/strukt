/**
 * What the chat suggests for a dashboard (UF-015, UF-016, UF-017): survey every tool first, one
 * view per piece of data, and comparisons as their own picks. Kept apart from the chat's flow
 * and copy, which live in instructions.ts.
 */
export const DASHBOARD_SUGGESTION_RULES = [
  'What a dashboard shows:',
  '- Before offering dashboards, call dashboardBuilder_survey with every server the dashboard',
  '  reads. It reads all their tools, groups them by topic, samples the read-only ones and suggests',
  '  one view for each piece of data and a few comparisons. Offer from all of it, grouped by topic,',
  '  not only the first tools. Sample a tool that needs arguments with dashboardBuilder_sample.',
  '- Each piece of data appears once, in the view the survey suggests: a count as a stat, a series',
  '  over time as a line, a list as a list or table. Never two widgets over the same tool and',
  '  fields. A second view only when the user asks for it, marked repeat: true.',
  '- Comparisons are new views, offered as their own picks: incidents vs issues opened, deploys vs',
  '  incidents, opened vs closed, sent vs bounced. When the user asks for one, merge the sources on',
  '  one time axis by day, group by _source, count, and name each line with group.labels.',
].join('\n');
