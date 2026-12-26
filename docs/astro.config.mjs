import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import { sidebar } from './src/sidebar.js';

export default defineConfig({
  site: 'https://pimlock.github.io',
  base: process.env.DOCS_BASE || '/firefox-context-tree',
  integrations: [
    starlight({
      title: 'Context Tree',
      description: 'Your Firefox tabs as a tree, and a named window for each task that you can put away and open again.',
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
