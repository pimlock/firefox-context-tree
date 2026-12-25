import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import { sidebar } from './src/sidebar.js';

const base = process.env.DOCS_BASE || '/firefox-context-tree';

export default defineConfig({
  site: 'https://pimlock.github.io',
  base,
  redirects: {
    // The page is a draft for now (#399).
    '/integrations/sidebery-import': `${base}/getting-started/installation/`,
  },
  integrations: [
    starlight({
      title: 'Context Tree',
      description: 'Tree-style tabs, named windows you can park, and a keyboard-first palette for Firefox. Agents welcome, with your approval.',
      logo: {
        src: './src/assets/logo.svg',
      },
      favicon: '/favicon.svg',
      customCss: ['./src/styles/custom.css'],
      head: [
        {
          tag: 'script',
          content:
            "(() => { const p = navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || ''; document.documentElement.dataset.os = /mac|iphone|ipad|ipod/i.test(p) ? 'mac' : 'other'; })();",
        },
      ],
      social: [
        {
          icon: 'github',
          label: 'GitHub',
          href: 'https://github.com/pimlock/firefox-context-tree',
        },
      ],
      sidebar,
      routeMiddleware: './src/routeData.js',
    }),
  ],
});
