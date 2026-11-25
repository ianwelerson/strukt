/**
 * What verification needs from the checks browser (@strukt/verify, in the daemon). Core doesn't
 * import it (same layer); the daemon passes one in, and tests pass their own.
 */
import type { FlowStep, PreviewSeen, RequestRule, ScreenSize } from '@strukt/shared';

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PortCapture {
  url: string;
  sizes: readonly ScreenSize[];
  outDir: string;
  name: string;
  waitFor?: string;
  flow?: readonly FlowStep[];
  record?: boolean;
  fake?: readonly RequestRule[];
  headers?: Record<string, string>;
  spaceId?: string;
  signal?: AbortSignal;
}

export interface PortCaptureResult {
  shots: { size: ScreenSize; path: string; status: number | null }[];
  gif: string | null;
  video: string | null;
  faked: { method: string; url: string; rule: string }[];
  pageErrors: string[];
}

export interface BrowserState {
  installed: boolean;
  video: boolean;
  version: string;
  bytes: number | null;
}

export interface VerifyPort {
  capture(req: PortCapture): Promise<PortCaptureResult>;
  probe(
    url: string,
    opts: { commitHeader?: string; headers?: Record<string, string>; signal?: AbortSignal },
  ): Promise<PreviewSeen>;
  /** Pixel diff of two PNG files. */
  diff(a: string, b: string): Promise<{ ratio: number; box: Box | null; width: number; height: number }>;
  /** Writes `box` of the PNG at `src` to `dest`. */
  crop(src: string, box: Box, dest: string): Promise<void>;
  browser(): BrowserState;
  /** Downloads the browser (after you confirm). */
  install(): Promise<BrowserState>;
}
