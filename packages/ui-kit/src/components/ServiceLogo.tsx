import { clsx } from 'clsx';
import { createContext, useContext, useEffect, type CSSProperties } from 'react';
import { initialsOf, serviceIconFor, type ServiceIcon } from './serviceIcons';
import styles from './ServiceLogo.module.css';

export { initialsOf, serviceIconFor, type ServiceIcon } from './serviceIcons';

/**
 * Where MCP servers' icons come from: the app asks the engine, which finds a server's favicon on
 * its website. `want` asks for one (once); `icon` gives it as a data: URL when it is here.
 */
export interface ServiceLogoSource {
  icon(serverId: string): string | null | undefined;
  want(serverId: string): void;
  /** The same for a service not connected yet, by its website, address or package (`site`). */
  siteIcon?(site: string): string | null | undefined;
  wantSite?(site: string): void;
}

export const ServiceLogoContext = createContext<ServiceLogoSource | null>(null);

export interface ServiceLogoProps {
  /** The service's name: its accessible name and tooltip ("Resend"). */
  name: string;
  /**
   * What else names it, most telling first: a provider id (`linear`), an MCP server's id,
   * command (`npx -y resend-mcp`) or URL. The name is tried after these.
   */
  hints?: readonly (string | null | undefined)[];
  /** An MCP server's id: without a known logo, its favicon is asked for. */
  mcpServer?: string | null | undefined;
  /**
   * A service not connected yet: its website, remote address or `npm:`/`pypi:` package. Without
   * a known logo, that site's favicon is asked for (cached by the engine, none while offline).
   */
  site?: string | null | undefined;
  /** An icon already in hand, as a data: URL. */
  src?: string | null | undefined;
  /** Width and height in px. Default 18. */
  size?: number;
  /** Text beside it names the service already: screen readers skip the logo. */
  decorative?: boolean;
  className?: string;
}

type Look =
  | { kind: 'icon'; icon: ServiceIcon; vars: CSSProperties }
  | { kind: 'image'; src: string }
  | { kind: 'letters'; text: string };

/** Which mark to draw: a known brand logo, the server's favicon, or its initials. */
function useLook({ name, hints = [], mcpServer, site, src, size = 18 }: ServiceLogoProps): Look {
  const icon = serviceIconFor(...hints, name);
  const source = useContext(ServiceLogoContext);
  const ask = !icon && !src && mcpServer && source ? mcpServer : null;
  const askSite = !icon && !src && !ask && site && source?.wantSite ? site : null;
  useEffect(() => {
    if (ask) source?.want(ask);
    else if (askSite) source?.wantSite?.(askSite);
  }, [ask, askSite, source]);
  if (icon) {
    const vars: Record<string, string> = {};
    if (icon.onDark) vars['--logo-dark'] = icon.onDark;
    if (icon.onLight) vars['--logo-light'] = icon.onLight;
    return { kind: 'icon', icon, vars: vars as CSSProperties };
  }
  const found = src ?? (ask ? source?.icon(ask) : askSite ? source?.siteIcon?.(askSite) : null);
  if (found && found.startsWith('data:image/')) return { kind: 'image', src: found };
  return { kind: 'letters', text: initialsOf(name, size < 16 ? 1 : 2) };
}

/**
 * A service's logo on a small tile: the brand's mark in its color (or in the theme's foreground
 * where the brand color would not show), an MCP server's favicon, or its initials.
 */
export function ServiceLogo(props: ServiceLogoProps) {
  const { name, size = 18, decorative, className } = props;
  const look = useLook(props);
  const a11y = decorative
    ? ({ 'aria-hidden': true } as const)
    : ({ role: 'img', 'aria-label': name } as const);
  return (
    <span
      className={clsx(styles.logo, look.kind === 'letters' && styles.letters, className)}
      style={
        {
          width: size,
          height: size,
          '--logo-size': `${size}px`,
          ...(look.kind === 'icon' ? look.vars : {}),
        } as CSSProperties
      }
      title={name}
      data-logo={look.kind === 'icon' ? look.icon.slug : look.kind}
      {...a11y}
    >
      {look.kind === 'icon' ? (
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d={look.icon.path} />
        </svg>
      ) : look.kind === 'image' ? (
        <img src={look.src} alt="" draggable={false} />
      ) : (
        look.text
      )}
    </span>
  );
}

/** The same logo inside an SVG drawing (Activity's live flow), top left at x, y; the drawing names it. */
export function ServiceLogoSvg(props: ServiceLogoProps & { x: number; y: number }) {
  const { size = 18, x, y } = props;
  const look = useLook(props);
  const pad = size * 0.17;
  const inner = size - pad * 2;
  return (
    <g
      className={clsx(styles.svgLogo, look.kind === 'letters' && styles.letters)}
      style={look.kind === 'icon' ? look.vars : undefined}
      data-logo={look.kind === 'icon' ? look.icon.slug : look.kind}
      aria-hidden="true"
    >
      <rect x={x} y={y} width={size} height={size} rx={size * 0.28} className={styles.tile} />
      {look.kind === 'icon' ? (
        <svg x={x + pad} y={y + pad} width={inner} height={inner} viewBox="0 0 24 24">
          <path d={look.icon.path} />
        </svg>
      ) : look.kind === 'image' ? (
        <image href={look.src} x={x + pad} y={y + pad} width={inner} height={inner} />
      ) : (
        <text
          x={x + size / 2}
          y={y + size / 2}
          textAnchor="middle"
          dominantBaseline="central"
          className={styles.svgText}
          style={{ fontSize: Math.max(8, size * 0.42) }}
        >
          {look.text}
        </text>
      )}
    </g>
  );
}
