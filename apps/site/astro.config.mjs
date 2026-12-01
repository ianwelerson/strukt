import { defineConfig } from 'astro/config';

// Set SITE_URL in the hosting provider (e.g. https://strukt.app) so canonical and social URLs are absolute.
export default defineConfig({
  site: process.env.SITE_URL || undefined,
  output: 'static',
  build: { inlineStylesheets: 'always' },
});
