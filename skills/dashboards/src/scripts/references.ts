/**
 * The skill's generated references, from the same catalog and schemas the Mac app's builder
 * reads: references/widgets.md (every widget kind, when to pick it, its rows, an example and its
 * props) and references/spec.schema.json (spec v1 as JSON Schema). The build writes them, so the
 * skill never drifts from the engine it ships.
 */
import { z } from 'zod';
import {
  DashboardSpecSchema,
  DASHBOARD_LAYOUT,
  MAX_SOURCES,
  MAX_WIDGETS,
  widgetCatalogForAgent,
} from '@strukt/shared/dashboards/index';

export function widgetsMarkdown(): string {
  const c = widgetCatalogForAgent();
  const out = [
    '# Widgets',
    '',
    'Generated from Strukt’s widget catalog. Each kind, when to pick it, the rows it draws from and an example as a spec writes it.',
    '',
    `## Layout`,
    '',
    DASHBOARD_LAYOUT.summary,
    '',
    `A dashboard has at most ${MAX_SOURCES} sources and ${MAX_WIDGETS} widgets.`,
    '',
    '## Row fields the engine fills in',
    '',
    ...Object.entries(c.rowFields).map(([k, v]) => `- \`${k}\`: ${v}`),
    '',
  ];
  for (const w of c.widgets) {
    out.push(
      `## ${w.title} (\`${w.kind}\`)`,
      '',
      w.summary,
      '',
      `- Use it for: ${w.use}`,
      `- Rows: ${w.rows === 'none' ? 'none, it shows what the spec says' : w.rows === 'one' ? 'the first row' : 'every row'}. ${w.dataShape}`,
      `- Size: ${w.size.w} wide and ${w.size.h} tall by default, at least ${w.size.minW} wide.`,
      '',
      '```json',
      JSON.stringify(w.example, null, 2),
      '```',
      '',
      '<details><summary>Props as JSON Schema</summary>',
      '',
      '```json',
      JSON.stringify(w.props, null, 2),
      '```',
      '',
      '</details>',
      '',
    );
  }
  return out.join('\n');
}

export const specSchemaJson = () =>
  `${JSON.stringify(z.toJSONSchema(DashboardSpecSchema, { io: 'input', unrepresentable: 'any' }), null, 2)}\n`;
