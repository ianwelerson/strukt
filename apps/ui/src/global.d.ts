import type { StruktBridge } from '@strukt/shared/browser';

declare global {
  interface Window {
    strukt?: StruktBridge;
  }
}
