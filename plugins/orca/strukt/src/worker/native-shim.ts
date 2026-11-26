// '@strukt/native-darwin' for the bundle. Strukt's process scanner imports the native addon's
// readers at the top, but the plugin hands the governor its own process source (macos.ts), so
// these are never called. Orca refuses native addons signed by others.
export type { ProcessEntry, ProcessDetails } from '@strukt/native-darwin/index';
const none = (): never => {
  throw new Error('The native addon is not available in Orca: use the plugin’s process source.');
};
export const listProcesses = none;
export const processDetails = none;
