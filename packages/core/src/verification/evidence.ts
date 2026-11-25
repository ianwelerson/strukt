/**
 * Evidence (D14.3): the screenshots of the preview check as a "Evidence" section in the PR, with
 * Before, Design and After per screen size, cropped to what changed, and a GIF and a video when
 * the project has a flow. They are uploaded through the code host after you confirm and never
 * committed to a branch. A host that can't take uploads gets a to-do with the files instead.
 */
import { replaceSection } from '../workflows/prs';
import type { VerifyShot } from '@strukt/db';
import { StruktError } from '@strukt/shared';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { SettingsService } from '../settings';
import type { SpacesService } from '../spaces';
import type { RequirementCheck, WorkflowsService } from '../workflows/engine';
import type { PrsService } from '../workflows/prs';
import type { VerificationService } from './index';
import type { Box, VerifyPort } from './port';

export const UploadEvidenceInput = z.object({ spaceId: z.string().min(1) }).strict();

const short = (sha: string) => sha.slice(0, 7);
const ROLE_LABEL: Record<VerifyShot['role'], string> = { before: 'Before', design: 'Design', after: 'After' };
const ORDER: VerifyShot['role'][] = ['before', 'design', 'after'];
/** Crop to the change only when it covers less than this share of the screen. */
const CROP_BELOW = 0.6;
const MARGIN = 24;

/** The evidence section: one table per size, Before, Design and After, then the recordings. */
export function evidenceMarkdown(input: {
  sha: string;
  sizes: { label: string; cells: { role: VerifyShot['role']; url: string }[] }[];
  gif?: string | null;
  video?: string | null;
  cropped: boolean;
}): string {
  const out = [
    `Checked on the preview of \`${short(input.sha)}\`${input.cropped ? ', cropped to the change' : ''}.`,
  ];
  for (const s of input.sizes) {
    const cells = ORDER.flatMap((r) => s.cells.filter((c) => c.role === r));
    out.push(
      '',
      `### ${s.label}`,
      '',
      `| ${cells.map((c) => ROLE_LABEL[c.role]).join(' | ')} |`,
      `| ${cells.map(() => '---').join(' | ')} |`,
      `| ${cells.map((c) => `![${ROLE_LABEL[c.role]} at ${s.label}](${c.url})`).join(' | ')} |`,
    );
  }
  if (input.gif || input.video) {
    out.push('', '### In action', '');
    if (input.gif) out.push(`![The change in action](${input.gif})`);
    if (input.video) out.push(`[Video of the change](${input.video})`);
  }
  return out.join('\n');
}

const hasEvidence = (body: string) => /(^|\n)## Evidence\n/.test(body);

export function createEvidence(deps: {
  verification: VerificationService;
  workflows: WorkflowsService;
  prs: PrsService;
  spaces: SpacesService;
  settings: SettingsService;
  port?: VerifyPort;
  onError?: (error: unknown, context: string) => void;
}) {
  const { verification: v, workflows, prs, spaces } = deps;
  const onError = deps.onError ?? (() => {});

  const box = (b: Box | null | undefined, w: number, h: number): Box | null =>
    b && b.width * b.height < CROP_BELOW * w * h ? b : null;

  /** Builds the cropped images, uploads them and writes the section. */
  async function upload(spaceId: string) {
    const space = spaces.get(spaceId);
    const pr = prs.prOf(spaceId);
    if (!pr || pr.state !== 'open') throw new StruktError('CONFLICT', 'Open the draft PR first.');
    if (!space.worktreePath) throw new StruktError('CONFLICT', 'This space has no folder.');
    const found = v.hostFor(space);
    if (!found?.host.uploadImage || !found.host.capabilities.has('uploadImage'))
      throw new StruktError(
        'CONFLICT',
        `${found?.host.displayName ?? 'This code host'} can't take images from Strukt. Add the evidence by hand.`,
      );
    const { host, repo } = found;
    const uploadImage = host.uploadImage!.bind(host);
    const preview = v.latest(spaceId, pr.headSha, 'preview');
    if (preview?.status !== 'passed')
      throw new StruktError('CONFLICT', `The preview check hasn't passed on ${short(pr.headSha)} yet.`);
    const visual = v.latest(spaceId, pr.headSha, 'visual');
    const all = [...preview.shots, ...(visual?.shots ?? [])];
    const after = all.filter((s) => s.role === 'after');
    const dir = v.evidenceDir(space, pr.headSha);
    const run = v.startRun(spaceId, pr.headSha, 'evidence', `Uploading evidence to PR #${pr.number}.`);
    try {
      let cropped = false;
      const shots: VerifyShot[] = [];
      const sizes: { label: string; cells: { role: VerifyShot['role']; url: string }[] }[] = [];
      for (const a of after) {
        const same = (s: VerifyShot) => s.page === a.page && s.width === a.width && s.height === a.height;
        const before = all.find((s) => s.role === 'before' && same(s));
        const design = all.find((s) => s.role === 'design' && same(s));
        // What changed: against Before, else against the design.
        let change: Box | null = null;
        if (deps.port && before && existsSync(before.path))
          change = box((await deps.port.diff(before.path, a.path)).box, a.width, a.height);
        else if (design) change = box(design.box, a.width, a.height);
        const label = `${a.page === '/' ? '' : `${a.page} at `}${a.width}×${a.height}`;
        const cells: { role: VerifyShot['role']; url: string }[] = [];
        for (const s of [before, design, a]) {
          if (!s || !existsSync(s.path)) continue;
          let file = s.path;
          if (change && deps.port) {
            const grown = {
              x: Math.max(0, change.x - MARGIN),
              y: Math.max(0, change.y - MARGIN),
              width: Math.min(a.width, change.x + change.width + MARGIN) - Math.max(0, change.x - MARGIN),
              height: Math.min(a.height, change.y + change.height + MARGIN) - Math.max(0, change.y - MARGIN),
            };
            file = path.join(dir, `evidence-${path.basename(s.path)}`);
            await deps.port.crop(s.path, grown, file);
            cropped = true;
          }
          const { url } = await uploadImage(repo, {
            name: path.basename(file),
            contentType: 'image/png',
            bytes: readFileSync(file),
          });
          cells.push({ role: s.role, url });
          shots.push({ ...s, path: file, url });
        }
        sizes.push({ label, cells });
      }
      const d = preview.data as { gif?: string | null; video?: string | null };
      // Code hosts take images inline; the video stays in the space's notes folder.
      const gif =
        d.gif && existsSync(d.gif)
          ? (
              await uploadImage(repo, {
                name: path.basename(d.gif),
                contentType: 'image/gif',
                bytes: readFileSync(d.gif),
              })
            ).url
          : null;
      const section = evidenceMarkdown({ sha: pr.headSha, sizes, gif, video: null, cropped });
      // The section is replaced on each update; the rest of the description stays yours.
      await prs.update({ spaceId, body: replaceSection(pr.body, 'Evidence', section) });
      v.endRun(
        run,
        'passed',
        `Evidence at ${sizes.length} size${sizes.length === 1 ? '' : 's'} in PR #${pr.number}.`,
        {
          shots,
          data: { gif, video: d.video ?? null },
        },
      );
    } catch (e) {
      v.endRun(run, 'failed', e instanceof Error ? e.message : String(e));
      throw e;
    }
    workflows.later(spaceId);
    return v.state({ spaceId });
  }

  workflows.onCard('evidence', async (spaceId, choice) => {
    if (choice === 0) await upload(spaceId).catch((e: unknown) => onError(e, 'uploading evidence'));
  });

  const requirement: RequirementCheck = async (ctx) => {
    if (!ctx.settings['prs.evidence']) return { status: 'skipped', reason: 'Turned off.' };
    if (!ctx.git?.own.length || !ctx.space.worktreePath)
      return { status: 'pending', reason: 'No commits yet.' };
    const sub = await v.subjectOf(ctx.space, ctx.git);
    if (!sub.ui) return { status: 'skipped', reason: 'Not a UI change, so there is nothing to show.' };
    if (ctx.data.approvals.preview === sub.sha)
      return { status: 'skipped', reason: `You confirmed ${short(sub.sha)} has no visual change.` };
    if (!v.sourceOf(ctx.space))
      return { status: 'skipped', reason: 'No preview is set up, so there is nothing to screenshot.' };
    const pr = prs.prOf(ctx.space.id);
    if (!pr || pr.state !== 'open') return { status: 'pending', reason: 'Added once the draft PR is open.' };
    if (v.latest(ctx.space.id, sub.sha, 'preview')?.status !== 'passed')
      return { status: 'pending', reason: 'Added after the preview check passes.' };
    const done = v.latest(ctx.space.id, sub.sha, 'evidence');
    if (done?.status === 'passed' && hasEvidence(pr.body)) return { status: 'passed', reason: done.reason };
    const current = ctx.workflow.phases[ctx.data.phase]?.id === ctx.phase.id;
    const found = v.hostFor(ctx.space);
    if (!found?.host.uploadImage || !found.host.capabilities.has('uploadImage')) {
      if (current)
        workflows.raiseCard(ctx.space.id, `evidence_todo:${short(sub.sha)}`, {
          kind: 'todo',
          title: `Add the evidence to PR #${pr.number} by hand`,
          body: `${found?.host.displayName ?? 'The code host'} can't take images from Strukt. The screenshots are in ${path.relative(ctx.space.worktreePath, v.evidenceDir(ctx.space, sub.sha))}; drag them into the PR description.`,
          options: [],
        });
      return {
        status: 'skipped',
        reason: `${found?.host.displayName ?? 'The code host'} can't take images from Strukt. A to-do lists the files to add by hand.`,
      };
    }
    if (done?.status === 'failed') return { status: 'failed', reason: done.reason, action: 'run' };
    if (current && !ctx.busy)
      workflows.raiseCard(ctx.space.id, 'evidence', {
        title: `Upload evidence to PR #${pr.number}?`,
        body: `Screenshots of ${short(sub.sha)}'s preview at each size go into the PR description through ${found.host.displayName}. Nothing is committed.`,
        options: [{ label: 'Upload evidence' }, { label: 'Not now' }],
      });
    return {
      status: 'waiting',
      reason: `Confirm uploading the evidence to PR #${pr.number}.`,
      action: 'run',
    };
  };
  workflows.registerRequirement('pr_evidence', requirement);

  return {
    upload: (input: z.input<typeof UploadEvidenceInput>) => upload(UploadEvidenceInput.parse(input).spaceId),
  };
}
export type EvidenceService = ReturnType<typeof createEvidence>;
