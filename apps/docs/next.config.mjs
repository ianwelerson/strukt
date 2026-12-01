import { createMDX } from 'fumadocs-mdx/next';

/** docs.strukt.app: a static export, served from Cloudflare static assets like strukt.app. */
const config = {
  output: 'export',
  trailingSlash: true,
  reactStrictMode: true,
  images: { unoptimized: true },
};

export default createMDX()(config);
