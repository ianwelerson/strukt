import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { StruktError } from './errors';

export const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

/**
 * Boot config for the daemon, read from `config.json` in the data folder.
 * Every field has a default, so a missing file or `{}` is a valid config.
 * User-facing settings (slots, modes, …) live in the database, not here.
 */
export const ConfigSchema = z.object({
  daemon: z
    .object({
      /** Stop after this many minutes with nothing queued, running, waiting or connected. 0 never stops. */
      idleShutdownMinutes: z.number().min(0).default(10),
      logLevel: z.enum(LOG_LEVELS).default('info'),
    })
    .prefault({}),
  engine: z
    .object({
      /** Time between engine ticks. */
      tickMs: z.number().int().min(50).default(1000),
      /** A step still running after this long is skipped on later ticks until it finishes. */
      stepTimeoutMs: z.number().int().min(10).default(10_000),
    })
    .prefault({}),
  housekeeping: z
    .object({
      /** You count as away after this many minutes without activity in any window. */
      awayAfterMinutes: z.number().min(1).default(15),
      /** Housekeeping intervals are multiplied by this while you are away. */
      awaySlowdown: z.number().min(1).default(6),
    })
    .prefault({}),
});

export type Config = z.infer<typeof ConfigSchema>;
export type ConfigInput = z.input<typeof ConfigSchema>;

export function parseConfig(input: unknown): Config {
  const result = ConfigSchema.safeParse(input ?? {});
  if (!result.success) {
    const issues = result.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new StruktError('INVALID_INPUT', `config.json has invalid values:\n${issues.join('\n')}`, {
      details: { issues },
    });
  }
  return result.data;
}

export const defaultConfig = (): Config => parseConfig({});

/** Reads and validates `config.json`. A missing file means all defaults. */
export function loadConfig(file: string): Config {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return defaultConfig();
    throw error;
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new StruktError('INVALID_INPUT', `config.json is not valid JSON: ${(error as Error).message}`, {
      cause: error,
    });
  }
  return parseConfig(json);
}
