import { PaneSwap } from '@strukt/ui-kit';
import {
  AppWindow,
  BookOpen,
  CalendarDays,
  Cable,
  CircleHelp,
  FileText,
  FolderCog,
  Gauge,
  Keyboard,
  LayoutDashboard,
  LifeBuoy,
  Lightbulb,
  Lock,
  Plug,
  Rocket,
  Search,
  SlidersHorizontal,
  SquareTerminal,
} from 'lucide-react';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { clsx } from 'clsx';
import v from '../views/Views.module.css';
import { useUi } from '../store';
import h from './Help.module.css';
import { GUIDE, GUIDE_HOME, guidePage, resolvePage, searchGuide, type HelpPage } from './guide';
import { parseInline, type Block, type Inline, type ListItem } from './markdown';
import { TopBar } from '../shell/TopBar';

/** Each guide page's icon, by what the page is about. A page not listed here gets a plain page. */
export const TOPIC_ICONS: Record<string, ReactNode> = {
  README: <BookOpen />,
  'getting-started': <Rocket />,
  concepts: <Lightbulb />,
  screens: <AppWindow />,
  dashboards: <LayoutDashboard />,
  today: <CalendarDays />,
  mcp: <Plug />,
  services: <Cable />,
  'strukt-folder': <FolderCog />,
  'security-and-privacy': <Lock />,
  troubleshooting: <LifeBuoy />,
  'reference/cli': <SquareTerminal />,
  'reference/settings': <SlidersHorizontal />,
  'reference/shortcuts': <Keyboard />,
  'reference/tui': <Gauge />,
};

const topicIcon = (id: string): ReactNode => TOPIC_ICONS[id] ?? <FileText />;

const SAFE_EXTERNAL = /^(https?:|mailto:)/i;

/** One line of guide text, with its links: other guide pages open in Help, the web in your browser. */
function InlineText({ text, page }: { text: string; page: string }) {
  const openHelp = useUi((s) => s.openHelp);
  const draw = (parts: Inline[]): ReactNode[] =>
    parts.map((p, i) => {
      if (p.kind === 'text') return <Fragment key={i}>{p.text}</Fragment>;
      if (p.kind === 'code') return <code key={i}>{p.text}</code>;
      if (p.kind === 'bold') return <b key={i}>{draw(p.parts)}</b>;
      if (p.kind === 'italic') return <i key={i}>{draw(p.parts)}</i>;
      if (SAFE_EXTERNAL.test(p.href))
        return (
          <a key={i} href={p.href} target="_blank" rel="noreferrer" title="Open in your browser">
            {draw(p.parts)}
          </a>
        );
      if (/^[a-z]+:/i.test(p.href)) return <Fragment key={i}>{draw(p.parts)}</Fragment>;
      const [path, anchor] = p.href.split('#');
      const to = path ? resolvePage(page, path) : page;
      return (
        <a
          key={i}
          href={`#${to}${anchor ? `#${anchor}` : ''}`}
          onClick={(e) => {
            e.preventDefault();
            openHelp(to, anchor);
          }}
        >
          {draw(p.parts)}
        </a>
      );
    });
  return <>{draw(parseInline(text))}</>;
}

function Items({ items, page }: { items: ListItem[]; page: string }) {
  return (
    <>
      {items.map((it, i) => (
        <li key={i}>
          <InlineText text={it.text} page={page} />
          {it.children.length ? (
            <ul>
              <Items items={it.children} page={page} />
            </ul>
          ) : null}
        </li>
      ))}
    </>
  );
}

function BlockView({ block, page }: { block: Block; page: string }) {
  switch (block.kind) {
    case 'heading': {
      const Tag = `h${Math.min(block.level, 4)}` as 'h1';
      return (
        <Tag id={`help-${block.id}`}>
          <InlineText text={block.text} page={page} />
        </Tag>
      );
    }
    case 'para':
      return (
        <p>
          <InlineText text={block.text} page={page} />
        </p>
      );
    case 'quote':
      return (
        <blockquote>
          <InlineText text={block.text} page={page} />
        </blockquote>
      );
    case 'code':
      return (
        <pre>
          <code>{block.text}</code>
        </pre>
      );
    case 'rule':
      return <hr />;
    case 'list':
      return block.ordered ? (
        <ol start={block.start}>
          <Items items={block.items} page={page} />
        </ol>
      ) : (
        <ul>
          <Items items={block.items} page={page} />
        </ul>
      );
    case 'table':
      return (
        <div className={h.tableWrap}>
          <table>
            <thead>
              <tr>
                {block.head.map((c, i) => (
                  <th key={i}>
                    <InlineText text={c} page={page} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((r, i) => (
                <tr key={i}>
                  {r.map((c, j) => (
                    <td key={j}>
                      <InlineText text={c} page={page} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}

function PageView({ page }: { page: HelpPage }) {
  return (
    <article className={h.doc} aria-label={page.title}>
      {page.blocks.map((b, i) => (
        <BlockView key={i} block={b} page={page.id} />
      ))}
    </article>
  );
}

/** Markdown drawn like the guide (release notes): headings, lists, code and links. */
export function MarkdownDoc({ blocks, label }: { blocks: Block[]; label: string }) {
  return (
    <article className={clsx(h.doc, h.compact)} aria-label={label}>
      {blocks.map((b, i) => (
        <BlockView key={i} block={b} page={GUIDE_HOME} />
      ))}
    </article>
  );
}

/** Help: the user guide bundled with the app, with its contents and search. */
export function HelpView() {
  const target = useUi((s) => s.help);
  const openHelp = useUi((s) => s.openHelp);
  const [query, setQuery] = useState('');
  const body = useRef<HTMLDivElement>(null);
  const page = guidePage(target.page) ?? guidePage(GUIDE_HOME) ?? GUIDE[0];
  const hits = query.trim() ? searchGuide(query) : null;

  useEffect(() => {
    if (hits) return;
    const el = target.anchor ? document.getElementById(`help-${target.anchor}`) : null;
    if (el) el.scrollIntoView?.({ block: 'start' });
    else body.current?.scrollTo?.({ top: 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target.page, target.anchor, hits === null]);

  const go = (id: string, anchor?: string) => {
    setQuery('');
    openHelp(id, anchor);
  };

  return (
    <>
      <TopBar
        title="Help"
        sub="The user guide for this version of Strukt. It works offline."
        actions={
          <label className={v.search}>
            <Search aria-hidden="true" />
            <input
              type="search"
              placeholder="Search the guide"
              aria-label="Search the guide"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
        }
      />
      <div className={v.set}>
        <nav className={v.setNav} aria-label="Contents">
          {GUIDE.map((p) => {
            const current = !hits && p.id === page?.id;
            return (
              <Fragment key={p.id}>
                <button
                  type="button"
                  className={v.sn}
                  aria-current={current ? 'page' : undefined}
                  onClick={() => go(p.id)}
                >
                  {topicIcon(p.id)}
                  <span className={h.navLabel}>{p.id === GUIDE_HOME ? 'Overview' : p.title}</span>
                </button>
                {current
                  ? p.sections
                      .filter((s) => s.level === 2)
                      .map((s) => (
                        <button
                          key={s.anchor}
                          type="button"
                          className={clsx(v.sn, h.sub)}
                          aria-current={target.anchor === s.anchor ? 'location' : undefined}
                          onClick={() => go(p.id, s.anchor)}
                        >
                          <span className={h.navLabel}>{s.heading}</span>
                        </button>
                      ))
                  : null}
              </Fragment>
            );
          })}
        </nav>
        <div className={v.setBody} ref={body}>
          {/* A new topic, or search results, fade in. Anchors on the same page only scroll. */}
          <PaneSwap id={hits ? 'search' : (page?.id ?? 'none')} className={h.in}>
            {hits ? (
              hits.length ? (
                <div className={h.hits} role="list" aria-label="Search results">
                  {hits.map((hit) => (
                    <button
                      key={`${hit.page.id}#${hit.section.anchor}`}
                      type="button"
                      role="listitem"
                      className={h.hit}
                      onClick={() => go(hit.page.id, hit.section.anchor || undefined)}
                    >
                      <b>{hit.section.heading}</b>
                      <small>{hit.page.id === GUIDE_HOME ? 'Overview' : hit.page.title}</small>
                      {hit.snippet ? <span>{hit.snippet}</span> : null}
                    </button>
                  ))}
                </div>
              ) : (
                <p className={v.desc}>Nothing in the guide matches “{query.trim()}”.</p>
              )
            ) : page ? (
              <PageView page={page} />
            ) : (
              <p className={v.desc}>This build has no user guide.</p>
            )}
          </PaneSwap>
        </div>
      </div>
    </>
  );
}

/** A small "Help" link that opens the guide at a page, for a screen's header or section. */
export function HelpLink({
  page,
  anchor,
  label = 'Help',
}: {
  page: string;
  anchor?: string;
  label?: string;
}) {
  const openHelp = useUi((s) => s.openHelp);
  return (
    <button
      type="button"
      className={h.link}
      onClick={() => openHelp(page, anchor)}
      title="Open this page of the user guide"
    >
      <CircleHelp aria-hidden="true" />
      <span>{label}</span>
    </button>
  );
}
