/**
 * The space's status line (D34.2): one short line the agent keeps current, shown beside the
 * space in the sidebar and the switcher. The agent sets it with a Strukt tool; nothing else in
 * the space changes.
 */
import type { HostTool, HostToolResult } from '@strukt/providers';
import { z } from 'zod';
import { cleanStatusLine, STATUS_LINE_MAX } from '../spaces';

export const STATUS_LINE_TOOL = 'set_status_line';

export const StatusLineArgs = z.object({ text: z.string().max(2000) }).strict();

/** What a space's session is told, when its agent has Strukt's tools. */
export const STATUS_LINE_INSTRUCTIONS =
  `Keep this space's status line current with the ${STATUS_LINE_TOOL} tool: one plain line of at most ${STATUS_LINE_MAX} characters on where the work stands, ` +
  'such as "Fixing the failing cart test" or "Waiting for your answer on the API shape". Set it when you start, when the state changes and before you end a turn. ' +
  'Write it for the user glancing at a list of spaces. No Markdown.';

export function statusLineTool(
  spaceId: string,
  set: (input: { spaceId: string; text: string }, by: 'agent') => unknown,
): HostTool {
  return {
    name: STATUS_LINE_TOOL,
    description:
      `Sets this space's status line, the one short line the user sees beside the space in Strukt's sidebar and switcher. ` +
      `text: at most ${STATUS_LINE_MAX} characters, plain words, where the work stands now. An empty text clears it.`,
    input: StatusLineArgs,
    readOnly: false,
    run: async (raw): Promise<HostToolResult> => {
      const parsed = StatusLineArgs.safeParse(raw ?? {});
      if (!parsed.success) return { text: 'Give text as one short line.', isError: true };
      try {
        set({ spaceId, text: parsed.data.text }, 'agent');
      } catch (error) {
        return { text: error instanceof Error ? error.message : String(error), isError: true };
      }
      const line = cleanStatusLine(parsed.data.text);
      return { text: line ? `Status line set: ${line}` : 'Status line cleared.' };
    },
  };
}
