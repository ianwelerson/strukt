// Types for build.mjs, for the tests and the skills' builds that import it.
import type * as esbuildNs from 'esbuild';

export const sharedDir: string;
export const repo: string;
export const esbuild: typeof esbuildNs;
export function struktSources(options?: { target?: 'browser' | 'node' }): esbuildNs.Plugin;
export function collector(): { files: Set<string>; plugin: esbuildNs.Plugin };
export function bundledPackages(
  files: Iterable<string>,
): { dir: string; name: string; version: string; license: unknown }[];
export function writeNotices(
  file: string,
  title: string,
  files: Iterable<string>,
): { dir: string; name: string; version: string; license: unknown }[];
export function pageOptions(
  entry: string,
  outfile: string,
  extra?: esbuildNs.BuildOptions,
): esbuildNs.BuildOptions;
export function scriptOptions(
  entry: string,
  outfile: string,
  extra?: esbuildNs.BuildOptions,
): esbuildNs.BuildOptions;
