// The part of jsdom the page tests use (the workspace has jsdom without its type package).
declare module 'jsdom' {
  export class JSDOM {
    constructor(html: string, options?: Record<string, unknown>);
    window: Window & typeof globalThis & { eval(code: string): unknown };
  }
}
