import { KitHostProvider } from '@strukt/ui-kit';
import type { ReactNode } from 'react';
import { PromptField } from './ai/PromptField';
import { useServerTools } from './project/dashboards/useSources';

/** What the kit's shared screens (the dashboard builder, the workflow editor) get from the app. */
const HOST = { PromptField, useServerTools };

/** Gives the kit's shared screens the app's prompt field and its MCP bridge. */
export function AppKitHost({ children }: { children: ReactNode }) {
  return <KitHostProvider host={HOST}>{children}</KitHostProvider>;
}
