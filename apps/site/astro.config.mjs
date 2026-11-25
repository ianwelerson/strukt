import { satteri } from '@astrojs/markdown-satteri';
import { defineConfig } from 'astro/config';
import { docLinks } from './src/docLinks.ts';

// Set SITE_URL in the hosting provider (e.g. https://strukt.app) so canonical and social URLs are absolute.
export default defineConfig({
  site: process.env.SITE_URL || undefined,
  output: 'static',
  build: { inlineStylesheets: 'always' },
  // The user guide's links between its own pages point at the site's docs pages.
  markdown: { processor: satteri({ hastPlugins: [docLinks] }) },
});
