// Copies the generated reference pages (docs/user/reference/*.md and the Orca plugins' reference,
// written by `pnpm docs:generate`) into the hosted docs, so the two never drift. Runs before
// every build. The other pages in content/docs are written for the site and edited there.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const out = fileURLToPath(new URL('../content/docs/', import.meta.url));

const PAGES = [
  [
    'reference/settings.md',
    'mac/reference/settings.mdx',
    'Settings reference',
    'Every setting in Strukt for Mac, with its default, its key and who can set it.',
  ],
  [
    'reference/cli.md',
    'mac/reference/cli.mdx',
    'Command line',
    'Every strukt command with its options and arguments, and whether Home may run it.',
  ],
  [
    'reference/tui.md',
    'mac/reference/tui.mdx',
    'Terminal dashboard',
    'Every key of strukt tui, the terminal dashboard, and the command each one runs.',
  ],
  [
    'reference/shortcuts.md',
    'mac/reference/shortcuts.mdx',
    'Keyboard shortcuts',
    "Strukt for Mac's own keyboard shortcuts, in the window, the switcher and a space.",
  ],
  [
    'orca/reference.md',
    'orca/reference.mdx',
    'Reference',
    'Every setting, command, shortcut and access, generated from the plugins.',
  ],
];

/** Where a link between guide pages lands on the site. */
const LINKS = {
  'screens.md#settings': '/mac/screens#settings',
  'screens.md#project-config': '/mac/screens#project-config',
  'troubleshooting.md#local-diagnostics': '/mac/troubleshooting#local-diagnostics',
  'services.md#experimental': '/mac/providers#experimental',
  'mcp.md': '/mac/mcp',
  'getting-started.md': '/mac/set-up',
  'concepts.md#travel-mode-and-offline': '/mac/offline',
  'concepts.md#the-engine-and-the-memory-governor': '/mac/engine',
  'concepts.md#providers': '/mac/providers',
  'concepts.md#layered-settings': '/mac/settings#layered-settings',
  'tui.md': '/mac/reference/tui',
};

/** MDX reads `<` and `{` as code: escape them outside code spans and blocks. */
function mdxSafe(text) {
  let fenced = false;
  return text
    .split('\n')
    .map((line) => {
      if (line.trim().startsWith('```')) {
        fenced = !fenced;
        return line;
      }
      if (fenced) return line;
      return line
        .split(/(`[^`]*`)/)
        .map((part, i) =>
          i % 2
            ? part
            : part
                .replace(/<(?!\/?(kbd|br|sup|sub)\b)/g, '&lt;')
                .replace(/\{/g, '&#123;')
                .replace(/\}/g, '&#125;'),
        )
        .join('');
    })
    .join('\n');
}

for (const [from, to, title, description] of PAGES) {
  let text = readFileSync(`${root}docs/user/${from}`, 'utf8');
  text = text
    .replace(/^# .+\n/m, '')
    .replace(/^<!--.*?-->\n+/gm, '')
    .replace(/\]\(((?:\.\.\/)?([\w./-]+\.md(?:#[\w-]+)?))\)/g, (m, _all, target) => {
      const url = LINKS[target];
      if (!url) throw new Error(`${from}: no page for the link ${target}. Add it to LINKS.`);
      return `](${url})`;
    });
  const front = `---\ntitle: ${JSON.stringify(title)}\ndescription: ${JSON.stringify(description)}\n---\n\n`;
  writeFileSync(`${out}${to}`, front + mdxSafe(text).trim() + '\n');
}
