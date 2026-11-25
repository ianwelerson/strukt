/**
 * A mapped CMS MCP server as a CMS provider (D14.6): staging, a preview token and what waits
 * to be published, each through the tool you confirmed in the mapping.
 */
import type { CmsCapability, CmsPending, CmsProvider } from '@strukt/providers';
import { StruktError } from '@strukt/shared';
import type { McpToolResult } from './connect';
import { renderArgs, type Mapping } from './mapping';
import { listIn, resultData } from './tracker';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : undefined);

export interface McpCmsOptions {
  id: string;
  displayName: string;
  mapping: Mapping;
  call: (tool: string, args: Record<string, unknown>) => Promise<McpToolResult>;
}

export function createMcpCms(o: McpCmsOptions): CmsProvider {
  const actions = o.mapping.actions;
  const capabilities = new Set<CmsCapability>(
    (['stage', 'previewToken', 'publishTodo'] as const).filter((a) => actions[a]),
  );
  async function run(action: string, values: Record<string, string>): Promise<unknown> {
    const a = actions[action];
    if (!a) throw new StruktError('UNAVAILABLE', `${o.displayName} has no tool mapped for this.`);
    return resultData(await o.call(a.tool, renderArgs(a.args, values)));
  }
  return {
    id: o.id,
    displayName: o.displayName,
    capabilities,
    async stage(workspace, entry) {
      await run('stage', { workspace, entry });
    },
    async previewToken(workspace) {
      const data = await run('previewToken', { workspace });
      const token = isObj(data) ? str(data.token ?? data.previewToken ?? data.preview_token) : str(data);
      if (!token) throw new StruktError('UNAVAILABLE', `${o.displayName} didn't return a preview token.`);
      return token.trim();
    },
    async publishTodo(workspace): Promise<CmsPending[]> {
      const data = await run('publishTodo', { workspace });
      return listIn(data).flatMap((x) => {
        const name = str(x.name ?? x.title ?? x.slug ?? x.full_slug ?? x.id);
        const url = str(x.url ?? x.link);
        return name ? [{ name, ...(url ? { url } : {}) }] : [];
      });
    },
  };
}
