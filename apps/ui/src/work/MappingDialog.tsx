/** Map an MCP server to a kind: pick a category, see what Strukt proposes, change any tool, confirm. */
import { Button, Dialog, FitBar, Select } from '@strukt/ui-kit';
import { useEffect, useState } from 'react';
import {
  ACTION_LABELS,
  MCP_CATEGORIES,
  type Mapping,
  type MappingProposal,
  type McpCategory,
  type McpServerView,
} from './mcpTypes';
import { live, useMcp } from './useMcp';
import m from './Mcp.module.css';

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const argText = (args: Record<string, string>) => {
  const parts = Object.entries(args).map(([k, v]) => `${k}=${v}`);
  return parts.length ? `(${parts.join(', ')})` : '';
};

/** Pick a category, see what Strukt proposes, change any tool, then confirm. */
export function MappingDialog({
  server,
  initial,
  onClose,
}: {
  server: McpServerView;
  initial?: McpCategory | undefined;
  onClose: () => void;
}) {
  const { act } = useMcp();
  const start = (initial ??
    (server.category !== 'other' ? server.category : server.suggestedCategory)) as McpCategory;
  const [category, setCategory] = useState<McpCategory>(start);
  const [proposal, setProposal] = useState<MappingProposal | null>(null);
  const [actions, setActions] = useState<Mapping['actions']>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const findMapping = async (c: McpCategory) => {
    setBusy(true);
    setError(undefined);
    try {
      const p = await act<MappingProposal>('mcp.propose', { id: server.id, category: c });
      setProposal(p);
      setActions(p.mapping.actions);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  // The first proposal comes on open; later ones when you pick another category.
  useEffect(() => {
    if (start === 'other' || !live()) return;
    let alive = true;
    act<MappingProposal>('mcp.propose', { id: server.id, category: start })
      .then((p) => {
        if (!alive) return;
        setProposal(p);
        setActions(p.mapping.actions);
      })
      .catch((e: unknown) => alive && setError(errText(e)));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const matching = busy || (!proposal && !error && category !== 'other' && live());
  const rows = proposal ? Object.keys(ACTIONS_FOR(category, proposal)) : [];
  const found = rows.filter((r) => actions[r]).length;
  async function save() {
    setBusy(true);
    setError(undefined);
    try {
      if (category === 'other' || !rows.length) await act('mcp.setCategory', { id: server.id, category });
      else
        await act('mcp.confirmMapping', { id: server.id, mapping: { category, actions }, confirmed: true });
      onClose();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      width={640}
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={`Map ${server.displayName}`}
      description="Pick what kind it is. Strukt matches its tools to the kind’s actions, and you can change any of them."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={() => void save()}>
            {category === 'other' || !rows.length ? 'Save the category' : 'Use this mapping'}
          </Button>
        </>
      }
    >
      <div className={m.dlg}>
        <div className={m.formRow}>
          <span className={m.meta}>Category</span>
          <Select
            label="Category"
            value={category}
            onChange={(v) => {
              const c = v as McpCategory;
              setProposal(null);
              setCategory(c);
              if (c !== 'other' && live()) void findMapping(c);
            }}
            options={MCP_CATEGORIES.map((c) => ({ value: c.id, label: c.label }))}
          />
        </div>
        {proposal && rows.length ? (
          <>
            <FitBar found={found} total={rows.length} label={`${found} of ${rows.length} actions`} />
            <div className={m.mapGrid}>
              {rows.map((action) => (
                <MapRow
                  key={action}
                  action={action}
                  tools={server.tools}
                  value={actions[action]}
                  source={proposal.sources[action]}
                  onChange={(v) => {
                    const next = { ...actions };
                    if (v) next[action] = v;
                    else delete next[action];
                    setActions(next);
                  }}
                />
              ))}
            </div>
            {category === 'tracker' ? (
              <p className={m.meta}>
                Its items show in Work next to your other trackers. Status moves still ask you first.
              </p>
            ) : (
              <p className={m.meta}>No Strukt screen uses this kind yet. Agents still get its tools.</p>
            )}
            {proposal.modelNote ? <p className={m.meta}>{proposal.modelNote}</p> : null}
          </>
        ) : category === 'other' ? (
          <p className={m.meta}>Agents get its {server.tools.length} tools as they are.</p>
        ) : (
          <p className={m.meta}>
            {matching ? 'Matching its tools…' : live() ? '' : 'Open the Strukt app to map a server.'}
          </p>
        )}
        {error ? (
          <p className={m.error} role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

/** The actions of a category in order: the ones proposed plus the rest of the tracker's. */
function ACTIONS_FOR(category: McpCategory, p: MappingProposal): Record<string, true> {
  const keys = category === 'tracker' ? Object.keys(ACTION_LABELS) : [];
  for (const k of Object.keys(p.mapping.actions)) if (!keys.includes(k)) keys.push(k);
  for (const k of Object.keys(p.sources)) if (!keys.includes(k)) keys.push(k);
  return Object.fromEntries(keys.map((k) => [k, true as const]));
}

function MapRow({
  action,
  tools,
  value,
  source,
  onChange,
}: {
  action: string;
  tools: string[];
  value: Mapping['actions'][string] | undefined;
  source: 'heuristic' | 'model' | 'known' | undefined;
  onChange: (v: Mapping['actions'][string] | undefined) => void;
}) {
  const [original] = useState(value);
  return (
    <>
      {value ? <span className={m.ok}>✓</span> : <span className={m.no}>○</span>}
      <span>
        {ACTION_LABELS[action] ?? action}
        {source === 'model' ? <span className={m.lo}> (suggested by the small model)</span> : null}
        {source === 'known' ? <span className={m.lo}> (how this service names it)</span> : null}
      </span>
      <Select
        label={`Tool for ${ACTION_LABELS[action] ?? action}`}
        value={value?.tool ?? ''}
        onChange={(tool) =>
          onChange(tool ? (original?.tool === tool ? original : { tool, args: {} }) : undefined)
        }
        options={[{ value: '', label: 'Not available' }, ...tools.map((t) => ({ value: t, label: t }))]}
      />
      {value && Object.keys(value.args).length ? <code>{argText(value.args)}</code> : null}
    </>
  );
}
