/**
 * MCP servers suggested for a project from its files, the same in the MCP tab (every project)
 * and a project's Connections tab (that project): a card per service with Connect and a More
 * menu with "Not for <project>", a notice with Undo, and "N dismissed" that opens the list with
 * Recommend again. It uses the catalog pieces Skills uses, so both behave alike.
 */
import { Button, ServiceLogo } from '@strukt/ui-kit';
import { EyeOff, Search } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { errorText } from '../home/useHome';
import { registryAddFor } from '../project/AddServerFlow';
import {
  CatalogCard,
  CatalogEmpty,
  CatalogError,
  CatalogLoading,
  CatalogSection,
  DismissedButton,
  DismissedFooter,
  DismissNotice,
  MoreMenu,
  ReasonLine,
} from '../skills/Catalog';
import type { Recommendation } from '../work/mcpTypes';
import { AddMcpServer, type KnownServer } from './AddMcpServer';
import { LookupOfficial } from './LookupOfficial';
import { OfficialBadge } from './McpOrigin';
import { siteOf } from './siteOf';

/** Backticks in a recommendation's text as code. */
export function codeSpans(text: string): ReactNode[] {
  return text
    .split(/(`[^`]+`)/)
    .map((part, i) =>
      part.startsWith('`') && part.endsWith('`') ? <code key={i}>{part.slice(1, -1)}</code> : part,
    );
}

/** The project a recommendation is for, by name. */
const projectOf = (r: Recommendation) => r.project ?? r.repo;

/** One suggested service: why, what was found, Connect and the More menu. */
export function McpSuggestionCard({
  rec: r,
  connecting,
  disabled,
  onConnect,
  onDismiss,
  onLookup,
}: {
  rec: Recommendation;
  connecting: boolean;
  disabled: boolean;
  onConnect: () => void;
  onDismiss: () => void;
  /** Looks on the service's website for its official server, when Strukt knows none. */
  onLookup?: (() => void) | undefined;
}) {
  const project = projectOf(r);
  return (
    <CatalogCard
      name={r.service}
      logo={
        <ServiceLogo
          name={r.service}
          hints={[r.search]}
          site={(r.official ? siteOf(r.official) : null) ?? (r.domain ? `https://${r.domain}` : null)}
          size={24}
          decorative
        />
      }
      badge={r.official ? <OfficialBadge service={r.service} /> : null}
      actions={
        <>
          <Button size="sm" variant="primary" loading={connecting} disabled={disabled} onClick={onConnect}>
            Connect…
          </Button>
          <MoreMenu
            label={`More for ${r.service}`}
            items={[
              ...(onLookup && !r.official && r.domain
                ? [
                    {
                      label: 'Look up its official server',
                      icon: <Search />,
                      description: `Reads ${r.domain} with a small AI call`,
                      onSelect: onLookup,
                    },
                  ]
                : []),
              {
                label: `Not for ${project}`,
                icon: <EyeOff />,
                description: `Stop recommending ${r.service} in ${project}`,
                onSelect: onDismiss,
              },
            ]}
          />
        </>
      }
      reason={<ReasonLine reason={r.title} from={r.from} />}
    >
      {codeSpans(r.detail)}
    </CatalogCard>
  );
}

/**
 * The Suggested section: the cards you haven't dismissed, then where they come from and the
 * dismissed ones. `recs` holds both, the dismissed ones marked `hidden`; null while they load.
 */
export function McpSuggestions({
  title,
  recs,
  filter = '',
  onHide,
  onConnected,
  onNoOfficial,
  emptyText,
}: {
  title: string;
  recs: Recommendation[] | null;
  /** Typed in the search: only suggestions that match. */
  filter?: string;
  /** Not for its project (true), or back again (false). */
  onHide: (r: Recommendation, hidden: boolean) => Promise<void>;
  /** A server was added: read the lists again. */
  onConnected: () => void;
  /** No official server to run: show the matches to pick from. */
  onNoOfficial: (r: Recommendation) => void;
  emptyText: string;
}) {
  const [dismissed, setDismissed] = useState<Recommendation | null>(null);
  const [showDismissed, setShowDismissed] = useState(false);
  const [finding, setFinding] = useState<string | null>(null);
  const [adding, setAdding] = useState<{ rec: Recommendation; known: KnownServer } | null>(null);
  const [lookup, setLookup] = useState<Recommendation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const footer = useRef<HTMLElement>(null);
  const q = filter.trim().toLowerCase();
  const matches = (r: Recommendation) =>
    !q || `${r.service} ${r.title} ${r.detail} ${projectOf(r)}`.toLowerCase().includes(q);
  const shown = (recs ?? []).filter((r) => !r.hidden && matches(r));
  const hidden = (recs ?? []).filter((r) => r.hidden);
  const hide = (r: Recommendation, to: boolean) => void onHide(r, to).catch((e) => setError(errorText(e)));
  async function connect(r: Recommendation) {
    setFinding(r.key);
    setError(null);
    try {
      const known = await registryAddFor(r.search, r.official);
      if (known) setAdding({ rec: r, known });
      else onNoOfficial(r);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setFinding(null);
    }
  }
  return (
    <CatalogSection
      title={title}
      info="Read from each project’s files on this Mac. Nothing connects on its own."
      {...(recs ? { count: shown.length } : {})}
      actions={
        <DismissedButton
          count={hidden.length}
          onClick={() => {
            setShowDismissed(true);
            requestAnimationFrame(() =>
              footer.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }),
            );
          }}
        />
      }
    >
      <CatalogError>{error}</CatalogError>
      {dismissed ? (
        <DismissNotice
          onUndo={() => {
            const r = dismissed;
            setDismissed(null);
            hide(r, false);
          }}
          onClose={() => setDismissed(null)}
        >
          {dismissed.service} won’t be recommended in {projectOf(dismissed)}. Bring it back from the dismissed
          list.
        </DismissNotice>
      ) : null}
      {recs === null ? (
        <CatalogLoading label="Loading recommendations" cards={2} />
      ) : shown.length ? (
        shown.map((r) => (
          <McpSuggestionCard
            key={r.key}
            rec={r}
            connecting={finding === r.key}
            disabled={finding !== null}
            onConnect={() => void connect(r)}
            onDismiss={() => {
              setDismissed(r);
              hide(r, true);
            }}
            onLookup={() => setLookup(r)}
          />
        ))
      ) : (
        <CatalogEmpty>{q ? `No recommendations match “${filter.trim()}”.` : emptyText}</CatalogEmpty>
      )}
      {recs !== null ? (
        <DismissedFooter
          ref={footer}
          items={hidden.map((r) => ({
            key: r.key,
            name: r.service,
            reason: r.title,
            from: r.from,
          }))}
          open={showDismissed}
          onOpenChange={setShowDismissed}
          onRestore={(key) => {
            const r = hidden.find((x) => x.key === key);
            if (r) hide(r, false);
          }}
        />
      ) : null}
      {adding ? (
        <AddMcpServer
          known={adding.known}
          {...(adding.rec.projectId ? { projectId: adding.rec.projectId } : {})}
          projectName={projectOf(adding.rec)}
          onClose={() => setAdding(null)}
          onDone={() => {
            setAdding(null);
            onConnected();
          }}
        />
      ) : null}
      {lookup ? (
        <LookupOfficial
          service={lookup.service}
          domain={lookup.domain ?? null}
          onClose={() => setLookup(null)}
          onFound={() => {
            setLookup(null);
            onConnected();
          }}
        />
      ) : null}
    </CatalogSection>
  );
}
