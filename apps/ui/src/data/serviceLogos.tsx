import { ServiceLogoContext, type ServiceLogoSource } from '@strukt/ui-kit';
import { useMemo, useRef, useState, type ReactNode } from 'react';

/**
 * Icons for every ServiceLogo in the window, asked from the engine once each: an MCP server's by
 * its id, and a service not connected yet (Discover, a recommendation) by its website, address
 * or package. The engine finds the favicon on the website, caches it for a week and fetches
 * nothing while offline, sending only the address. Without the engine (sample data in a browser)
 * services keep their initials.
 */
export function ServiceLogoSourceProvider({ children }: { children: ReactNode }) {
  const [icons, setIcons] = useState<Record<string, string | null>>({});
  const [sites, setSites] = useState<Record<string, string | null>>({});
  const asked = useRef(new Set<string>());
  const askedSites = useRef(new Set<string>());
  const source = useMemo<ServiceLogoSource>(
    () => ({
      icon: (id) => icons[id],
      want(id) {
        const bridge = window.strukt;
        if (!bridge || asked.current.has(id)) return;
        asked.current.add(id);
        bridge
          .query<{ id: string; icon: string | null }>('mcp.icon', { id })
          .then((r) => setIcons((m) => ({ ...m, [id]: r.icon })))
          .catch(() => setIcons((m) => ({ ...m, [id]: null })));
      },
      siteIcon: (site) => sites[site],
      wantSite(site) {
        const bridge = window.strukt;
        if (!bridge || askedSites.current.has(site)) return;
        askedSites.current.add(site);
        bridge
          .query<{ site: string; icon: string | null }>('mcp.siteIcon', { site })
          .then((r) => setSites((m) => ({ ...m, [site]: r.icon })))
          .catch(() => setSites((m) => ({ ...m, [site]: null })));
      },
    }),
    [icons, sites],
  );
  return <ServiceLogoContext.Provider value={source}>{children}</ServiceLogoContext.Provider>;
}
