/**
 * The website's Worker on Cloudflare: it serves the built site (`dist/`) from Workers static
 * assets, sends www.strukt.app to strukt.app and the old /docs/ pages to docs.strukt.app. Nothing
 * else runs here.
 */
interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
}

/** The documentation lives on its own site. */
const DOCS = 'https://docs.strukt.app/';

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.hostname === 'www.strukt.app') {
      url.hostname = 'strukt.app';
      return Response.redirect(url.toString(), 301);
    }
    if (url.pathname === '/docs' || url.pathname.startsWith('/docs/')) return Response.redirect(DOCS, 301);
    return env.ASSETS.fetch(request);
  },
};
