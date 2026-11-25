/** @strukt/home: Home: the long-running chat that knows every project and space. */
export const PACKAGE = '@strukt/home' as const;
export * from './tools';
export * from './snapshot';
export * from './start';
export * from './digest';
export * from './today';
export { HOME_INSTRUCTIONS, memoryBlock } from './instructions';
export { createHomeStore, dayOf, type HomeStore } from './store';
export {
  builderScope,
  createHome,
  ENGINE_STOPPED_TURN,
  OFFLINE_TURN_MS,
  RECONNECT_GRACE_MS,
  STOP_GRACE_MS,
  TURN_STALL_MS,
  snapshotBlock,
  HomeSendInput,
  ExploreServerInput,
  DashboardChatInput,
  HomeTimelineInput,
  HomeActionIdInput,
  HomeConfirmInput,
  HomeNewChapterInput,
  ChatModelInput,
  ChatProviderInput,
  TASK_MODELS,
  MemoryAddInput,
  MemoryUpdateInput,
  MemoryIdInput,
  type HomeDeps,
  type HomeService,
  type ProjectChatService,
  type HomeTimeline,
} from './service';
