/**
 * Settings › About: the app's name, icon and version, who made it, its release notes, license
 * and third-party notices (both bundled with the build) and the site.
 */
import appIconUrl from '@strukt/brand/app-icon.svg?url';
import { Button, Dialog, Label } from '@strukt/ui-kit';
import { ExternalLink, FileText, Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import { MarkdownDoc } from '../help/Help';
import h from '../help/Help.module.css';
import { parseMarkdown } from '../help/markdown';
import { useUi } from '../store';
import v from '../views/Views.module.css';
import c from './Catalog.module.css';
import { Row } from './CatalogForm';

/** Who made Strukt: Settings › About links here, in your browser. */
export const CREATOR_URL = 'https://ianwelerson.com';
/** Strukt's site. */
export const SITE_URL = 'https://strukt.app';

const RAW = import.meta.glob(['../../../../LICENSE', '../../../../THIRD_PARTY_NOTICES.md'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;
const bundled = (name: string) => Object.entries(RAW).find(([path]) => path.endsWith(name))?.[1] ?? '';
export const LICENSE_TEXT = bundled('/LICENSE');
export const NOTICES_TEXT = bundled('/THIRD_PARTY_NOTICES.md');

type Doc = 'license' | 'notices';
const DOCS: Record<Doc, { title: string; description: string; text: () => string }> = {
  license: { title: 'License', description: 'Strukt is open source.', text: () => LICENSE_TEXT },
  notices: {
    title: 'Third-party notices',
    description: 'The open-source packages Strukt includes.',
    text: () => NOTICES_TEXT,
  },
};

const errorText = (e: unknown) => (e instanceof Error ? e.message.replace(/^.*?Error: /, '') : String(e));

/** The running version: from the app, or none in a plain browser. */
function useVersion(): string | null {
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void window.strukt
      ?.updates()
      .then((u) => live && u?.current && setVersion(u.current))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return version;
}

export function AboutSettings() {
  const version = useVersion();
  const [doc, setDoc] = useState<Doc | null>(null);
  const [error, setError] = useState<string | null>(null);
  const open = doc ? DOCS[doc] : null;

  async function showWhatsNew() {
    setError(null);
    try {
      const w = await window.strukt!.whatsNew();
      useUi.getState().openDialog({ kind: 'whatsNew', version: w.version, notes: w.notes });
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <>
      <div className={c.about}>
        <img className={c.aboutIcon} src={appIconUrl} alt="" />
        <div className={c.aboutName}>
          <b>Strukt</b>
          <small>{version ? `Version ${version}` : 'Open source, made for macOS'}</small>
        </div>
      </div>
      <div className={v.fgroup}>
        <Label>Credits</Label>
        <Row
          label={
            <>
              Created by{' '}
              <a className={c.lnkInline} href={CREATOR_URL} target="_blank" rel="noreferrer">
                Ian Welerson
              </a>
            </>
          }
          hint="Strukt is open source."
        >
          {null}
        </Row>
        <Row label="Website" hint="Downloads, the guide and what Strukt does.">
          <Button
            size="sm"
            icon={<ExternalLink size={14} />}
            onClick={() => window.open(SITE_URL, '_blank', 'noopener')}
          >
            Open strukt.app
          </Button>
        </Row>
      </div>
      <div className={v.fgroup}>
        <Label>Release notes and licenses</Label>
        {version && window.strukt ? (
          <Row label="What's new" hint={`The release notes for Strukt ${version}.`}>
            <Button size="sm" icon={<Sparkles size={14} />} onClick={() => void showWhatsNew()}>
              What&apos;s new
            </Button>
          </Row>
        ) : null}
        <Row label="License" hint="MIT License.">
          <Button size="sm" icon={<FileText size={14} />} onClick={() => setDoc('license')}>
            Show the license
          </Button>
        </Row>
        <Row label="Third-party notices" hint="The open-source packages Strukt includes and their licenses.">
          <Button size="sm" icon={<FileText size={14} />} onClick={() => setDoc('notices')}>
            Show the notices
          </Button>
        </Row>
      </div>
      {error ? <p className={c.err}>{error}</p> : null}
      <Dialog
        open={!!open}
        onOpenChange={(o) => (o ? undefined : setDoc(null))}
        title={open?.title ?? ''}
        description={open?.description ?? ''}
        width={640}
        footer={
          <Button variant="primary" onClick={() => setDoc(null)}>
            Close
          </Button>
        }
      >
        <div className={h.notes}>
          {open ? <MarkdownDoc blocks={parseMarkdown(open.text())} label={open.title} /> : null}
        </div>
      </Dialog>
    </>
  );
}
