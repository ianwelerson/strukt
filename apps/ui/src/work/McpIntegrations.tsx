import { Button, SearchField, Select, ServiceLogo } from '@strukt/ui-kit';
import { Plus } from 'lucide-react';
import { useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react';
import {
  MCP_CATEGORIES,
  type InstallInput,
  type McpCategory,
  type McpServerView,
  type Recommendation,
  type RegistryServer,
  type ServerConfig,
} from './mcpTypes';
import { findRecommended, live, useMcp } from './useMcp';
import { AddApiSource } from '../mcp/AddApiSource';
import { AddMcpServer } from '../mcp/AddMcpServer';
import { McpServerCard } from '../mcp/McpServerCard';
import { LookupOfficial } from '../mcp/LookupOfficial';
import { OfficialBadge, OriginLabel } from '../mcp/McpOrigin';
import type { McpOrigin } from '@strukt/shared/browser';
import { MappingDialog } from './MappingDialog';
import { siteOf } from '../mcp/siteOf';
import m from './Mcp.module.css';
import w from './Work.module.css';

export function Section({
  title,
  count,
  right,
  action,
  children,
}: {
  title: string;
  count?: number;
  right?: string;
  /** The section's own add button, on the right of its title. */
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={title}>
      <div className={m.secTitle}>
        <h3>{title}</h3>
        {count !== undefined ? <span className={m.n}>{count}</span> : null}
        {right ? (
          <span className={m.r} title={right}>
            {right}
          </span>
        ) : null}
        {action ? <span className={right ? m.act : m.actEnd}>{action}</span> : null}
      </div>
      {children}
    </section>
  );
}

/** What a connect dialog starts from: a registry result, a recommendation or your own server. */
export interface ConnectRequest {
  displayName: string;
  source: 'registry' | 'manual' | 'recommended';
  registryName?: string;
  config: ServerConfig;
  inputs: InstallInput[];
  category: McpCategory;
  /** Who publishes it, shown at its review (ADR 0040). */
  origin?: McpOrigin | null;
  /** Its repository, linked at its review. */
  repository?: string | null;
}

/** Connected through MCP, Recommended and Discover, with their dialogs. */
export function McpSections({
  addOpen,
  onAddClose,
  onAdd,
  addApiOpen = false,
  onAddApiClose = () => {},
  onAddApi,
}: {
  addOpen: boolean;
  onAddClose: () => void;
  /** Opens Add MCP server from the section's header. */
  onAdd?: () => void;
  addApiOpen?: boolean;
  onAddApiClose?: () => void;
  /** Opens Add API source from the section's header. */
  onAddApi?: () => void;
}) {
  const { servers, recommendations, load } = useMcp();
  const [connect, setConnect] = useState<ConnectRequest | null>(null);
  const [mapping, setMapping] = useState<{ server: McpServerView; category?: McpCategory } | null>(null);
  const discover = useRef<{ searchFor(q: string, category: McpCategory): void }>(null);
  useEffect(() => {
    void load();
  }, [load]);
  // API sources are their own list (ADR 0028), though Strukt serves each as a server.
  const list = (servers ?? []).filter((s) => s.transport !== 'api');
  const apis = (servers ?? []).filter((s) => s.transport === 'api');
  const [finding, setFinding] = useState<string | null>(null);
  const [lookup, setLookup] = useState<Recommendation | null>(null);
  /** Opens the connect dialog for the service's official server, else shows Discover's matches. */
  async function connectRecommended(r: Recommendation) {
    setFinding(r.key);
    try {
      const best = await findRecommended(r.search, r.official);
      if (best)
        setConnect({
          displayName: best.title,
          source: 'registry',
          registryName: best.name,
          config: best.installs[0]!.config,
          inputs: best.installs[0]!.inputs,
          category: r.category,
          origin: best.origin ?? null,
          repository: best.repository,
        });
      // Nothing runnable from here: show the matches so you can pick one.
      else discover.current?.searchFor(r.search, r.category);
    } catch {
      discover.current?.searchFor(r.search, r.category);
    } finally {
      setFinding(null);
    }
  }
  return (
    <div className={m.sections}>
      <Section
        title="Connected through MCP"
        count={list.length}
        right="Mapped to a kind so Strukt can use them like built-ins"
        action={onAdd ? <AddServerButton onClick={onAdd} /> : null}
      >
        {list.length ? (
          <div className={w.icards}>
            {list.map((s) => (
              <McpServerCard
                key={s.id}
                server={s}
                onChanged={() => void load()}
                onMap={() => setMapping({ server: s })}
              />
            ))}
          </div>
        ) : (
          <p className={m.empty}>No MCP servers yet. Find one below, or add your own.</p>
        )}
      </Section>
      <Section
        title="API sources"
        count={apis.length}
        right="APIs Strukt calls itself for dashboards"
        action={onAddApi ? <AddApiButton onClick={onAddApi} /> : null}
      >
        {apis.length ? (
          <div className={w.icards}>
            {apis.map((s) => (
              <McpServerCard key={s.id} server={s} onChanged={() => void load()} />
            ))}
          </div>
        ) : (
          <p className={m.empty}>No API sources yet. Add one to chart an API that has no MCP server.</p>
        )}
      </Section>
      {recommendations.length ? (
        <Section title="Recommended for your repos">
          {recommendations.map((r) => (
            <div key={r.key} className={m.recbox}>
              <ServiceLogo
                name={r.service}
                hints={[r.search]}
                site={(r.official ? siteOf(r.official) : null) ?? r.domain ?? null}
                size={28}
                decorative
              />
              <div className={m.recMain}>
                <b>
                  {r.title} {r.official ? <OfficialBadge service={r.service} /> : null}
                </b>
                <div>{codeSpans(r.detail)}</div>
              </div>
              {!r.official && r.domain ? (
                <Button size="sm" variant="ghost" onClick={() => setLookup(r)}>
                  Look it up…
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="primary"
                loading={finding === r.key}
                disabled={finding !== null}
                onClick={() => void connectRecommended(r)}
              >
                Connect…
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  void useMcp
                    .getState()
                    .act('mcp.dismiss', { key: r.key })
                    .catch(() => {})
                }
              >
                Dismiss
              </Button>
            </div>
          ))}
        </Section>
      ) : null}
      <Discover ref={discover} onConnect={setConnect} />
      {lookup ? (
        <LookupOfficial
          service={lookup.service}
          domain={lookup.domain ?? null}
          onClose={() => setLookup(null)}
          onFound={() => {
            setLookup(null);
            void load();
            discover.current?.searchFor(lookup.search, lookup.category);
          }}
        />
      ) : null}
      {connect ? (
        <AddMcpServer
          known={connect}
          onClose={() => setConnect(null)}
          onDone={(server) => {
            setConnect(null);
            void load();
            if (server && connect.category !== 'other') setMapping({ server, category: connect.category });
          }}
        />
      ) : null}
      {addOpen ? (
        <AddMcpServer
          onClose={onAddClose}
          onDone={() => {
            onAddClose();
            void load();
          }}
        />
      ) : null}
      {addApiOpen ? (
        <AddApiSource
          onClose={onAddApiClose}
          onDone={() => {
            onAddApiClose();
            void load();
          }}
        />
      ) : null}
      {mapping ? (
        <MappingDialog server={mapping.server} initial={mapping.category} onClose={() => setMapping(null)} />
      ) : null}
    </div>
  );
}

/** Backticked words in copy become code. */
function codeSpans(text: string) {
  return text
    .split(/(`[^`]+`)/)
    .map((part, i) =>
      part.startsWith('`') ? <code key={i}>{part.slice(1, -1)}</code> : <span key={i}>{part}</span>,
    );
}

function Discover({
  ref,
  onConnect,
}: {
  ref: Ref<{ searchFor(q: string, category: McpCategory): void }>;
  onConnect: (req: ConnectRequest) => void;
}) {
  const { results, search, searching, error } = useMcp();
  const [text, setText] = useState('');
  const [categories, setCategories] = useState<Record<string, McpCategory>>({});
  const [forced, setForced] = useState<McpCategory | null>(null);
  const [installs, setInstalls] = useState<Record<string, string>>({});
  const [lookup, setLookup] = useState<string | null>(null);
  const q = text.trim();
  // Nothing official among the matches: offer to look on the service's own website.
  const noOfficial =
    live() && q.length > 1 && !searching && results !== null && !results.some((r) => r.origin?.official);
  const input = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    if (results === null) void search(live() ? '' : 'bitbucket').then(() => !live() && setText('bitbucket'));
  }, [results, search]);
  useImperativeHandle(
    ref,
    () => ({
      searchFor(q: string, category: McpCategory) {
        setText(q);
        setForced(category);
        void search(q);
        input.current?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
        input.current?.focus();
      },
    }),
    [search],
  );
  return (
    <Section title="Discover" right="Official MCP Registry">
      <div className={m.searchRow}>
        <SearchField
          ref={input}
          label="Search MCP servers"
          placeholder="Search MCP servers…"
          hint="registry.modelcontextprotocol.io"
          value={text}
          onChange={(e) => {
            const q = e.target.value;
            setText(q);
            setForced(null);
            clearTimeout(timer.current);
            timer.current = setTimeout(() => void search(q), 300);
          }}
        />
      </div>
      {error ? <p className={m.error}>{error}</p> : null}
      <div className={m.reg} aria-busy={searching || undefined}>
        {(results ?? []).length === 0 ? (
          <div className={m.dr}>
            <span className={m.meta}>{searching ? 'Searching…' : 'No servers match.'}</span>
          </div>
        ) : null}
        {(results ?? []).map((r) => {
          const install = r.installs.find((i) => i.id === installs[r.name]) ?? r.installs[0];
          const category = categories[r.name] ?? forced ?? r.category;
          return (
            <div key={r.name} className={m.dr}>
              <ServiceLogo name={r.title || r.name} hints={[r.name]} site={siteOf(r)} size={28} decorative />
              <div className={m.drText}>
                <b>
                  {r.title || r.name}
                  {r.origin?.official ? <OfficialBadge service={r.origin.service} /> : null}
                  {r.title && r.title !== r.name ? <span className={m.drId}>{idOf(r)}</span> : null}
                </b>
                {r.origin && !r.origin.official ? <OriginLabel origin={r.origin} /> : null}
                {r.description ? <small className={m.drDesc}>{r.description}</small> : null}
                {install ? (
                  <span className={m.drRun}>
                    <code>{install.command}</code>
                    <span>{install.transport}</span>
                  </span>
                ) : (
                  <span className={m.meta}>No package or URL to run it from here.</span>
                )}
              </div>
              <div className={m.drSide}>
                {r.installs.length > 1 ? (
                  <Select
                    label={`Run ${r.title || r.name} as`}
                    value={install!.id}
                    onChange={(v) => setInstalls({ ...installs, [r.name]: v })}
                    options={r.installs.map((i) => ({ value: i.id, label: i.label }))}
                  />
                ) : null}
                <Select
                  label={`Use ${r.title || r.name} as`}
                  value={category}
                  onChange={(v) => setCategories({ ...categories, [r.name]: v as McpCategory })}
                  options={MCP_CATEGORIES.map((c) => ({ value: c.id, label: c.label }))}
                />
                <Button
                  size="sm"
                  disabled={!install}
                  onClick={() =>
                    install &&
                    onConnect({
                      displayName: r.title,
                      source: 'registry',
                      registryName: r.name,
                      config: install.config,
                      inputs: install.inputs,
                      category,
                      origin: r.origin ?? null,
                      repository: r.repository,
                    })
                  }
                >
                  Connect…
                </Button>
              </div>
            </div>
          );
        })}
      </div>
      {noOfficial ? (
        <div className={m.lookupRow}>
          <span className={m.meta}>No official server for “{q}” in the registry or Strukt’s list.</span>
          <Button size="sm" variant="ghost" onClick={() => setLookup(q)}>
            Look it up on its website…
          </Button>
        </div>
      ) : null}
      <p className={m.note}>
        {live() ? '' : 'Example results. '}Official servers come first. Pick what each server is for, then
        Connect. You see the exact command before anything runs.
      </p>
      {lookup ? (
        <LookupOfficial
          service={lookup}
          onClose={() => setLookup(null)}
          onFound={() => {
            setLookup(null);
            void search(lookup);
          }}
        />
      ) : null}
    </Section>
  );
}

/** A registry result's name, or where Strukt checked an official server it found elsewhere. */
const idOf = (r: RegistryServer) =>
  r.from && r.from !== 'registry' && r.website ? r.website.replace(/^https:\/\//, '') : r.name;

/** The Add MCP server button, above the sections and in its section's header. */
export const AddServerButton = ({ onClick }: { onClick: () => void }) => (
  <Button size="sm" icon={<Plus />} onClick={onClick}>
    Add MCP server
  </Button>
);

export const AddApiButton = ({ onClick }: { onClick: () => void }) => (
  <Button size="sm" icon={<Plus />} onClick={onClick}>
    Add API source
  </Button>
);
