/**
 * The website's Worker on Cloudflare: it serves the built site (`dist/`) from Workers static
 * assets and sends www.strukt.app to strukt.app. Nothing else runs here.
 */
interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.hostname === 'www.strukt.app') {
      url.hostname = 'strukt.app';
      return Response.redirect(url.toString(), 301);
    }
    return env.ASSETS.fetch(request);
  },
};
