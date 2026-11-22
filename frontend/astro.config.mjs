import { defineConfig } from 'astro/config';
import mdx from '@astrojs/mdx';

export default defineConfig({
  integrations: [mdx()],
  output: 'static',
  build: { format: 'file' },
  redirects: {
    '/auth/slack_custom': '/auth/slack',
  },
  publicDir: './src/assets',
  trailingSlash: 'never',
  devToolbar: { enabled: false },
});
