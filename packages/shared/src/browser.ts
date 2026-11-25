/**
 * The part of @strukt/shared that runs anywhere, including the renderer. No Node imports here:
 * paths, config and logging live in the main entry.
 */
export {
  BRIDGE_EVENTS,
  BRIDGE_QUERIES,
  BRIDGE_WRITES,
  type AppCommand,
  type BridgeEvent,
  type BridgeEventType,
  type BridgeQuery,
  type BridgeWrite,
  type EditorFrameConfig,
  type EngineStatus,
  type OpenedEditor,
  type StruktBridge,
  type TerminalStreamChunk,
  type ManualUpdateReason,
  type UpdateOffReason,
  type UpdateStatus,
  type WhatsNew,
  type CliLinkStatus,
} from './bridge';
export * from './features';
export * from './shortcuts';
export * from './settingsCatalog';
export * from './autonomy';
export * from './experience';
export * from './workflowSchema';
export * from './prompts';
export * from './verify';
export * from './projectFiles';
export * from './projectPage';
export * from './dashboards';
export * from './versions';
export * from './services';
export * from './experimental';
export * from './defaultAgent';
export * from './generators';
export * from './mcpServices';
export * from './agentErrors';
export * from './mcpState';
export * from './mcpPaste';
export * from './apiSource';
export * from './diagnostics';
export * from './mcpOfficial';
