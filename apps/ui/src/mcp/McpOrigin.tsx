/**
 * Who publishes an MCP server, the same everywhere a server shows (ADR 0040): an Official badge
 * for the service's own server, "Runs through mcp-dir on GitHub, not Neon" for one tied to a
 * service it isn't from, and "Published by usefulapi.io" for any other. Services Strukt tested get "Tested with Strukt". Nothing else is said.
 */
import {
  MCP_TESTED_LABEL,
  mcpOriginText,
  mcpPublisherNote,
  mcpServiceOf,
  serverOriginOf,
  shortRepoUrl,
  type McpOrigin,
} from '@strukt/shared/browser';
import { ProviderBadge } from '@strukt/ui-kit';
import { clsx } from 'clsx';
import { BadgeCheck } from 'lucide-react';
import type { ReactNode } from 'react';
import type { McpServerView } from '../work/mcpTypes';
import f from './mcp.module.css';

/** The badge on a service's own server. */
export function OfficialBadge({ service }: { service?: string | null }) {
  return (
    <span
      className={clsx(f.badge, f.official)}
      title={service ? `Published by ${service}` : 'Published by the service itself'}
    >
      <BadgeCheck size={12} aria-hidden="true" />
      Official
    </span>
  );
}

/**
 * A server's name with its Official badge right after it, on the name's line. Every place that
 * shows the badge with a name it doesn't lay out itself uses this (a dialog title, a list row):
 * cards take the badge in their `badge` slot, which puts it in the same place.
 */
export function NameWithBadge({
  name,
  origin,
  className,
}: {
  name: ReactNode;
  origin: McpOrigin | null | undefined;
  className?: string | undefined;
}) {
  if (!origin?.official) return <>{name}</>;
  return (
    <span className={clsx(f.titleLine, className)}>
      {name}
      <OfficialBadge service={origin.service} />
    </span>
  );
}

/**
 * Who publishes a server you are about to connect, from the MCP Registry, with its repository:
 * the service itself, or someone else, and then a nudge to read the repository first. The words
 * are `mcpPublisherNote`'s, the same `strukt mcp preview` prints.
 */
export function PublisherNote({
  origin,
  repository,
}: {
  origin: McpOrigin | null | undefined;
  repository?: string | null | undefined;
}) {
  const note = mcpPublisherNote(origin, repository);
  return (
    <p className={f.publisher}>
      {note.who}
      {note.next ? <> {note.next}</> : null}
      {note.repository ? (
        <>
          {' '}
          <a href={note.repository} target="_blank" rel="noreferrer">
            {shortRepoUrl(note.repository)}
          </a>
        </>
      ) : null}
    </p>
  );
}

/** The mark on a service Strukt tested end to end. */
export const TestedMark = () => <ProviderBadge tested label={MCP_TESTED_LABEL} />;

/**
 * The Official badge, or who a third-party server runs through. Nothing when no publisher is
 * known (a program you typed in).
 */
export function OriginLabel({
  origin,
  className,
}: {
  origin: McpOrigin | null | undefined;
  className?: string;
}) {
  if (!origin) return null;
  if (origin.official) return <OfficialBadge service={origin.service} />;
  return <span className={clsx(f.origin, className)}>{mcpOriginText(origin)}</span>;
}

/** A connected server's publisher: from the engine, or worked out here for sample servers. */
export function originOfServer(
  m: Pick<McpServerView, 'displayName' | 'id' | 'registryName' | 'transport' | 'command' | 'category'> & {
    origin?: McpOrigin | null;
  },
): McpOrigin | null {
  if (m.origin !== undefined) return m.origin;
  const service = mcpServiceOf({
    names: [m.displayName, m.id, m.registryName, m.command],
    category: m.category,
  });
  return serverOriginOf(m, service?.name ?? null);
}
