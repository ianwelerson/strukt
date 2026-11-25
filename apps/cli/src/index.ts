/** @strukt/cli: The strukt command line. */
export const PACKAGE = '@strukt/cli' as const;
export { buildProgram, CliFailure, EXIT, type CliDeps, type CliConnection } from './program';
export { main, nodeDeps, daemonEntry } from './main';
