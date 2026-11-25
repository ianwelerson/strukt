/**
 * What's new: the running version's release notes, once after an update and from Settings ›
 * Advanced › Updates. The update's own notes when this app downloaded it; otherwise the
 * CHANGELOG bundled into the renderer when it was built (unsigned builds have no updater).
 */
import { Button, Dialog } from '@strukt/ui-kit';
import { useEffect } from 'react';
import { MarkdownDoc } from '../help/Help';
import h from '../help/Help.module.css';
import { parseMarkdown, type Block } from '../help/markdown';
import { useUi } from '../store';

const RAW = import.meta.glob('../../../../CHANGELOG.md', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;
export const BUNDLED_CHANGELOG = Object.values(RAW)[0] ?? '';

/** Each `## <version>` section of a changelog, in order, with its markdown. */
export function changelogSections(source: string): { version: string; body: string }[] {
  const out: { version: string; body: string }[] = [];
  for (const part of source.split(/^## /m).slice(1)) {
    const nl = part.indexOf('\n');
    const head = (nl < 0 ? part : part.slice(0, nl)).trim();
    const version = head.split(/\s+/)[0]!.replace(/^v/, '');
    out.push({ version, body: nl < 0 ? '' : part.slice(nl + 1).trim() });
  }
  return out;
}

/**
 * The notes for a version from a changelog: its own section, its release's for a pre-release
 * (`0.5.0-test.2` → `0.5.0`), else Unreleased for a build with no section yet.
 */
export function notesFor(version: string, source = BUNDLED_CHANGELOG): string | null {
  const sections = changelogSections(source);
  const base = version.replace(/^v/, '').split(/[-+]/)[0]!;
  const hit =
    sections.find((s) => s.version === version.replace(/^v/, '')) ??
    sections.find((s) => s.version === base) ??
    sections.find((s) => s.version.toLowerCase() === 'unreleased');
  return hit?.body || null;
}

/** Opens What's new by itself on the first launch of a new version. */
export function useWhatsNewOnLaunch() {
  useEffect(() => {
    const api = window.strukt;
    void api
      ?.whatsNew?.()
      .then(async (w) => {
        if (!w?.show) return;
        // A Mac that still needs first-run setup gets setup, not notes: its record can say an
        // update ran when only the engine's data is new (an uninstall that left the window's
        // folder). The engine answers later than the window, so ask it before showing anything.
        const setup = await api.query<{ done: boolean; projects: number }>('setup.state').catch(() => null);
        if (setup && !setup.done && setup.projects === 0) return;
        const ui = useUi.getState();
        // First-run setup or another question comes first; the notes stay in Settings.
        if (ui.dialog) return;
        ui.openDialog({ kind: 'whatsNew', version: w.version, notes: w.notes });
      })
      .catch(() => {});
  }, []);
}

export function WhatsNewDialog() {
  const dialog = useUi((s) => s.dialog);
  const openDialog = useUi((s) => s.openDialog);
  if (dialog?.kind !== 'whatsNew') return null;
  const notes = dialog.notes?.trim() || notesFor(dialog.version);
  const blocks: Block[] = notes ? parseMarkdown(notes) : [];
  const close = () => openDialog(null);
  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : close())}
      title={`What's new in Strukt ${dialog.version}`}
      description={
        dialog.notes ? 'From the release notes of this update.' : 'From the notes bundled with this version.'
      }
      width={560}
      footer={
        <Button variant="primary" onClick={close}>
          Close
        </Button>
      }
    >
      <div className={h.notes}>
        {blocks.length ? (
          <MarkdownDoc blocks={blocks} label="Release notes" />
        ) : (
          <p className={h.empty}>This version came without release notes.</p>
        )}
      </div>
    </Dialog>
  );
}
