/**
 * Nothing an agent starts outlives the daemon that started it. The watcher and the process group
 * helpers live in `@strukt/providers` so every agent provider starts its program the same way.
 */
export { killGroup, LIFELINE_FD, REAP_GRACE_S, REAPER_SCRIPT, reaperArgv } from '@strukt/providers';
