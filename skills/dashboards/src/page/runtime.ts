/**
 * The parts of a Claude artifact's runtime a dashboard page uses, typed here from what the page
 * calls: `claude.use(name)` resolves a capability, or null when this view can't run it. Tests pass
 * fakes of the same shape.
 */

export interface ToolResult {
  content?: { type: string; text?: unknown }[];
  structuredContent?: unknown;
  isError?: boolean;
  /** For a cached result, when it was stored. */
  cache?: { storedAt: number; revalidating?: boolean };
}

export interface McpError {
  code: string;
  message: string;
  server?: string;
  retryable?: boolean;
  retryAfterMs?: number;
}

export type WatchEvent = { type: 'data'; result: ToolResult } | { type: 'error'; error: McpError };

export interface CacheOptions {
  staleTime?: number;
  gcTime?: number;
  refresh?: boolean;
}

export interface McpApi {
  watchTool(
    server: string,
    tool: string,
    input: unknown,
    handler: (event: WatchEvent) => void,
    options?: { cache?: CacheOptions; refetchInterval?: number },
  ): () => void;
  callTool(
    server: string,
    tool: string,
    input?: unknown,
    options?: { cache?: false | CacheOptions },
  ): Promise<ToolResult>;
}

export interface SampleApi {
  (
    input: string | { role: 'user' | 'assistant'; content: string }[],
    options?: { modelTier?: string; cache?: boolean },
  ): Promise<{
    text: string;
  }>;
}

export interface DocRef {
  get(): Promise<{ exists: boolean; data(): Record<string, unknown> | undefined }>;
  set(data: Record<string, unknown>): Promise<void>;
}

export interface DbApi {
  doc(path: string): DocRef;
}

export interface UserApi {
  id(): Promise<string | null>;
}

export interface DesktopApi {
  install: { state(): Promise<string>; request(): Promise<unknown> };
}

export interface PermissionsApi {
  manage(): Promise<void>;
}

export interface Capabilities {
  mcp: McpApi;
  sample: SampleApi;
  db: DbApi;
  user: UserApi;
  desktop: DesktopApi;
  permissions: PermissionsApi;
}

export interface ClaudeRuntime {
  use<K extends keyof Capabilities>(name: K): Promise<Capabilities[K] | null>;
}

/** The page's runtime, or null outside Claude (the page then says where to open it). */
export function runtimeOf(win: unknown): ClaudeRuntime | null {
  const claude = (win as { claude?: { use?: unknown } }).claude;
  return claude && typeof claude.use === 'function' ? (claude as ClaudeRuntime) : null;
}
