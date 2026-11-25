import {
  EXT_REQUEST,
  isExtEvent,
  parseExtResponse,
  type ExtEvent,
  type ExtMethod,
  type ExtMethods,
  type ExtRequest,
} from './protocol';

/** How the extension reaches the app: requests out, answers and events in. */
export interface StruktChannel {
  request<M extends ExtMethod>(method: M, params: ExtMethods[M]['params']): Promise<ExtMethods[M]['result']>;
  onEvent(listener: (event: ExtEvent) => void): { dispose(): void };
}

export interface ChannelTransport {
  /** Sends a request to the app (the frame posts it to its parent). */
  post(message: ExtRequest): void;
  /** Delivers messages from the app (the frame passes only its parent's). Returns an unsubscribe. */
  subscribe(handler: (data: unknown) => void): () => void;
}

/** A request the app never answered fails after this long. */
export const REQUEST_TIMEOUT_MS = 30_000;

/** A channel over a message transport, matching answers to requests by id. */
export function createChannel(transport: ChannelTransport, timeoutMs = REQUEST_TIMEOUT_MS): StruktChannel {
  let next = 1;
  const pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  const listeners = new Set<(event: ExtEvent) => void>();
  transport.subscribe((data) => {
    if (isExtEvent(data)) {
      for (const listener of listeners) listener(data);
      return;
    }
    const response = parseExtResponse(data);
    const waiting = response && pending.get(response.id);
    if (!response || !waiting) return;
    pending.delete(response.id);
    clearTimeout(waiting.timer);
    if (response.error !== undefined) waiting.reject(new Error(response.error));
    else waiting.resolve(response.result);
  });
  return {
    request(method, params) {
      const id = next++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error('Strukt did not answer in time.'));
        }, timeoutMs);
        pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
        transport.post({ type: EXT_REQUEST, id, method, params } as ExtRequest);
      });
    },
    onEvent(listener) {
      listeners.add(listener);
      return { dispose: () => void listeners.delete(listener) };
    },
  };
}
