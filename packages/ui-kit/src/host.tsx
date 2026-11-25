/**
 * What a screen of the kit needs from the app it runs in, given once near the top of the tree. The
 * Mac app gives its own prompt editor and its MCP bridge, a plugin gives its own. Without a host,
 * the kit's plain fields are used and no server's tools are known.
 */
import { createContext, forwardRef, useContext, type ComponentType, type ReactNode, type Ref } from 'react';
import { PromptEditor, type PromptEditorProps } from './components/PromptEditor';
import type { DashboardTool } from './builder/types';

/** The props of a prompt, brief or instructions field: the kit's PromptEditor, without its preview. */
export type PromptFieldProps = Omit<PromptEditorProps, 'renderPreview'> & { ref?: Ref<HTMLTextAreaElement> };

export interface ServerTools {
  tools: DashboardTool[] | null;
  error: string | null;
}

export interface KitHost {
  /** The field every prompt, brief and instructions field uses. */
  PromptField: ComponentType<PromptFieldProps>;
  /** A server's tools as last listed. Null while loading or without a server. Must be a hook. */
  useServerTools: (serverId: string | null) => ServerTools;
}

const plainPromptField = forwardRef<HTMLTextAreaElement, Omit<PromptEditorProps, 'renderPreview'>>(
  function PlainPromptField(props, ref) {
    return <PromptEditor ref={ref} {...props} />;
  },
) as ComponentType<PromptFieldProps>;

const noTools = (): ServerTools => ({ tools: null, error: null });

const HostContext = createContext<KitHost>({ PromptField: plainPromptField, useServerTools: noTools });

export function KitHostProvider({ host, children }: { host: Partial<KitHost>; children: ReactNode }) {
  const outer = useContext(HostContext);
  return <HostContext.Provider value={{ ...outer, ...host }}>{children}</HostContext.Provider>;
}

/** The host's prompt field. */
export const PromptField = forwardRef<HTMLTextAreaElement, Omit<PromptEditorProps, 'renderPreview'>>(
  function HostPromptField(props, ref) {
    const { PromptField: Field } = useContext(HostContext);
    return <Field ref={ref} {...props} />;
  },
);

/** A server's tools, through the host. */
export function useServerTools(serverId: string | null): ServerTools {
  return useContext(HostContext).useServerTools(serverId);
}
