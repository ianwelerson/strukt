import { EXT_RESPONSE, type ExtRequest, type ExtResponse } from '@strukt/strukt-vscode/protocol';
import { useDrafts } from '../ai/drafts';
import { useUi } from '../store';
import { cleanMessage } from './pool';

const bridge = () => {
  const api = typeof window !== 'undefined' ? window.strukt : undefined;
  if (!api) throw new Error('The editor is not connected to Strukt.');
  return api;
};

/**
 * Answers the strukt-vscode extension in a space's editor frame. The request was already
 * checked (`parseExtRequest`); the space is the frame's own, never one the extension names.
 * Engine calls go through the app's bridge, which checks them again in the main process.
 */
export async function answerExtRequest(spaceId: string, request: ExtRequest): Promise<unknown> {
  switch (request.method) {
    case 'ai.draft': {
      const { text } = request.params as { text: string };
      useDrafts.getState().put(spaceId, text);
      return { drafted: true };
    }
    case 'ticket.draft': {
      // Create ticket, prefilled; you pick the tracker and confirm in the dialog.
      const { title, description } = request.params as { title: string; description: string };
      useUi.getState().openDialog({ kind: 'createTicket', spaceId, title, description });
      return { opened: true };
    }
    case 'ai.log': {
      const timeline = await bridge().query<{
        entries: { kind: string; text: string; turnId: string | null }[];
        live: { provider: string };
      }>('ai.timeline', { spaceId });
      const lastTurn = [...timeline.entries].reverse().find((e) => e.turnId)?.turnId;
      const agent = timeline.live.provider === 'claude' ? 'Claude' : timeline.live.provider || 'The AI';
      const KINDS: Record<string, 'tool' | 'you' | 'agent' | 'error'> = {
        tool_use: 'tool',
        user: 'you',
        assistant: 'agent',
        error: 'error',
      };
      return {
        entries: timeline.entries
          .filter((e) => e.turnId === lastTurn && KINDS[e.kind])
          .map((e) => ({ kind: KINDS[e.kind]!, text: e.text, agent })),
      };
    }
    case 'changes.hunks':
      return bridge().query('ai.hunks', { spaceId, ...request.params });
    case 'changes.keep':
      return bridge().write('ai.keepHunk', { spaceId, ...request.params });
    case 'changes.revert':
      return bridge().write('ai.revertHunk', { spaceId, ...request.params });
    case 'changes.turn':
      return bridge().query('ai.turnFiles', { spaceId, ...request.params });
    case 'changes.turnFile':
      return bridge().query('ai.turnFile', { spaceId, ...request.params });
    case 'run.status':
      return bridge().query('run.status', { spaceId, ...request.params });
    case 'run.start':
    case 'run.stop':
    case 'run.restart':
      return bridge().write(request.method, { spaceId });
    default:
      throw new Error('Strukt does not offer that to the editor.');
  }
}

/** Runs a request and builds the response the frame gets. */
export async function respond(spaceId: string, request: ExtRequest): Promise<ExtResponse> {
  try {
    return { type: EXT_RESPONSE, id: request.id, result: await answerExtRequest(spaceId, request) };
  } catch (error) {
    return {
      type: EXT_RESPONSE,
      id: request.id,
      error: error instanceof Error ? cleanMessage(error.message) : String(error),
    };
  }
}
