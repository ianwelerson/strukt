/**
 * Links between guide pages are written for the repo (`concepts.md#approvals`,
 * `../reference/cli.md`). On the site they point at the docs pages instead.
 */
import { posix } from 'node:path';

/** The site path for a guide file, relative to docs/user ("reference/cli.md" → "/docs/reference/cli/"). */
export function docPath(file: string): string {
  const id = file.replace(/\.md$/i, '').toLowerCase();
  return id === 'readme' ? '/docs/' : `/docs/${id}/`;
}

/** A link as the site needs it, given the guide file it sits in; other links stay as they are. */
export function siteHref(href: string, from: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#') || href.startsWith('/')) return href;
  const [path, hash] = href.split('#', 2);
  if (!path || !/\.md$/i.test(path)) return href;
  const target = posix.normalize(posix.join(posix.dirname(from), path));
  if (target.startsWith('..')) return href;
  return `${docPath(target)}${hash ? `#${hash}` : ''}`;
}

/** Where a guide page sits under docs/user, from the file being compiled. */
function guideFile(fileURL: URL | undefined): string | null {
  const path = fileURL ? decodeURIComponent(fileURL.pathname) : '';
  const marker = '/docs/user/';
  const at = path.lastIndexOf(marker);
  return at < 0 ? null : path.slice(at + marker.length);
}

interface LinkNode {
  properties?: Record<string, unknown>;
}

/** A hast plugin for Astro's Markdown processor: rewrites `<a href>` in the guide's pages. */
export const docLinks = {
  name: 'strukt-doc-links',
  element: {
    filter: ['a'],
    visit(
      node: Readonly<LinkNode>,
      ctx: { fileURL: URL | undefined; setProperty: (n: Readonly<LinkNode>, k: string, v: unknown) => void },
    ) {
      const from = guideFile(ctx.fileURL);
      const href = node.properties?.href;
      if (from === null || typeof href !== 'string') return;
      const next = siteHref(href, from);
      if (next !== href) ctx.setProperty(node, 'href', next);
    },
  },
};
