/**
 * How Strukt uses a server, in its details dialog: the kind it is mapped to and each action's
 * tool, or that it isn't mapped yet with what Strukt found, or what agents get without a mapping.
 */
import { FitBar, Label } from '@strukt/ui-kit';
import { categoryLabel, type McpServerView } from '../work/mcpTypes';
import { argText } from '../work/MappingDialog';
import f from './mcp.module.css';

/** The card's one line about it: the kind and how much fits, or that it needs mapping. */
export function mappingLine(s: McpServerView): { text: string; warn: boolean } | null {
  if (s.transport === 'api') return null;
  if (s.mapping)
    return {
      text: `${categoryLabel(s.category)}, ${s.mapping.fit.found} of ${s.mapping.fit.total} actions`,
      warn: false,
    };
  if (s.needsMapping && s.status === 'connected') return { text: 'Not mapped yet', warn: true };
  return null;
}

export function MappingSummary({ server: s }: { server: McpServerView }) {
  if (s.transport === 'api') return null;
  if (s.mapping)
    return (
      <div className={f.mapping} aria-label="How Strukt uses it">
        <Label>How Strukt uses it</Label>
        <FitBar
          found={s.mapping.fit.found}
          total={s.mapping.fit.total}
          label={`${s.mapping.fit.found} of ${s.mapping.fit.total} actions`}
        />
        {s.mapping.rows.map((r) => (
          <div key={r.action} className={f.maprow}>
            {r.tool ? <span className={f.mapOk}>✓</span> : <span className={f.mapNo}>○</span>}
            <span>{r.tool ? `${r.action} → ${r.tool}${argText(r.args)}` : `${r.action}, not available`}</span>
          </div>
        ))}
      </div>
    );
  if (s.needsMapping && s.status === 'connected')
    return (
      <div className={f.mapping} aria-label="How Strukt uses it">
        <Label>How Strukt uses it</Label>
        {s.proposal ? (
          <FitBar
            found={s.proposal.fit.found}
            total={s.proposal.fit.total}
            label={`${s.proposal.fit.found} of ${s.proposal.fit.total} actions found`}
          />
        ) : null}
        <p className={f.note}>
          Not mapped yet. Map it to see its issues in Work.
          {s.proposal ? ' Check what Strukt found, then use it.' : ''}
        </p>
      </div>
    );
  return (
    <p className={f.note}>
      {s.category === 'other' || s.category === 'tracker'
        ? `Agents can use its ${s.tools.length} tools as they are. Map it to a kind so Strukt can use it too.`
        : `Agents can use its ${s.tools.length} tools. No Strukt screen uses ${categoryLabel(s.category).toLowerCase()} servers yet.`}
    </p>
  );
}
