import { clsx } from 'clsx';
import { createContext, Fragment, useContext, type ReactNode } from 'react';
import { parseInline, parseMarkdown, type Block, type Inline, type ListItem } from '../help/markdown';
import styles from './Markdown.module.css';

/** Links that may open: the web (in your browser) and mail. Anything else stays text. */
const SAFE = /^(https?:|mailto:)/i;

/**
 * Files of the space a chat names (the files its steps read or wrote): inline code that is one
 * of them opens it in the editor. Left out, code stays text.
 */
export interface FileLinks {
  has(path: string): boolean;
  open(path: string): void;
}
export const FileLinksContext = createContext<FileLinks | null>(null);

/** A file of the space, as code you can click to open in the editor. */
export function FileLink({ path, children }: { path: string; children?: ReactNode }) {
  const links = useContext(FileLinksContext);
  if (!links) return <code>{children ?? path}</code>;
  return (
    <button
      type="button"
      className={styles.fileLink}
      title={`Open ${path} in the editor`}
      onClick={() => links.open(path)}
    >
      <code>{children ?? path}</code>
    </button>
  );
}

function InlineText({ text }: { text: string }) {
  const links = useContext(FileLinksContext);
  const draw = (parts: Inline[]): ReactNode[] =>
    parts.map((p, i) => {
      if (p.kind === 'text') return <Fragment key={i}>{p.text}</Fragment>;
      if (p.kind === 'code')
        return links?.has(p.text.replace(/^\.\//, '')) ? (
          <FileLink key={i} path={p.text.replace(/^\.\//, '')}>
            {p.text}
          </FileLink>
        ) : (
          <code key={i}>{p.text}</code>
        );
      if (p.kind === 'bold') return <strong key={i}>{draw(p.parts)}</strong>;
      if (p.kind === 'italic') return <em key={i}>{draw(p.parts)}</em>;
      return SAFE.test(p.href) ? (
        <a key={i} href={p.href} target="_blank" rel="noreferrer" title={p.href}>
          {draw(p.parts)}
        </a>
      ) : (
        <Fragment key={i}>{draw(p.parts)}</Fragment>
      );
    });
  return <>{draw(parseInline(text))}</>;
}

function Items({ items }: { items: ListItem[] }) {
  return (
    <>
      {items.map((it, i) => (
        <li key={i}>
          <InlineText text={it.text} />
          {it.children.length ? (
            <ul>
              <Items items={it.children} />
            </ul>
          ) : null}
        </li>
      ))}
    </>
  );
}

function BlockView({ block }: { block: Block }) {
  switch (block.kind) {
    case 'heading':
      return (
        <p className={clsx(styles.h, block.level <= 2 && styles.h2)}>
          <InlineText text={block.text} />
        </p>
      );
    case 'para':
      return (
        <p>
          <InlineText text={block.text} />
        </p>
      );
    case 'quote':
      return (
        <blockquote>
          <InlineText text={block.text} />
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
          <Items items={block.items} />
        </ol>
      ) : (
        <ul>
          <Items items={block.items} />
        </ul>
      );
    case 'table':
      return (
        <div className={styles.table}>
          <table>
            <thead>
              <tr>
                {block.head.map((c, i) => (
                  <th key={i}>
                    <InlineText text={c} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((r, i) => (
                <tr key={i}>
                  {r.map((c, j) => (
                    <td key={j}>
                      <InlineText text={c} />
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

/**
 * An agent's message as markdown: paragraphs, headings, lists, code blocks, tables, quotes and
 * links. HTML is never rendered, and only web and mail links open (in your browser).
 */
export function Markdown({ text, className }: { text: string; className?: string }) {
  return (
    <div className={clsx(styles.md, className)}>
      {parseMarkdown(text).map((b, i) => (
        <BlockView key={i} block={b} />
      ))}
    </div>
  );
}
