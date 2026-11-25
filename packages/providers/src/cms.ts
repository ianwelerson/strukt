/**
 * CMSs (D14.6): content that ships beside the code. Strukt stages a space's content in the
 * environment's CMS workspace, gets a preview token so the checks browser sees unpublished
 * content, and lists what waits to be published, so the hand-off can say "needs publish before
 * QA" and leave publishing to you. Publishing itself is never done by Strukt.
 */

export const CMS_CAPABILITIES = ['stage', 'previewToken', 'publishTodo'] as const;
export type CmsCapability = (typeof CMS_CAPABILITIES)[number];

/** Something that waits to be published. */
export interface CmsPending {
  name: string;
  url?: string;
}

export interface CmsProvider {
  readonly id: string;
  readonly displayName: string;
  readonly capabilities: ReadonlySet<CmsCapability>;
  /** Stages an entry in a workspace (a space or release in the CMS). (`stage`) */
  stage?(workspace: string, entry: string): Promise<void>;
  /** A token that lets a preview show the workspace's unpublished content. (`previewToken`) */
  previewToken?(workspace: string): Promise<string>;
  /** What in the workspace waits to be published. (`publishTodo`) */
  publishTodo?(workspace: string): Promise<CmsPending[]>;
}
