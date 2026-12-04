import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

export default defineConfig({
  site: 'https://pimlock.github.io',
  base: process.env.DOCS_BASE || '/firefox-context-tree',
  integrations: [
    starlight({
      title: 'Context Tree',
      description: 'Tree-style tabs and named windows for Firefox.',
      logo: {
        src: './src/assets/logo.svg',
      },
      favicon: '/favicon.svg',
      customCss: ['./src/styles/custom.css'],
      social: [
        {
          icon: 'github',
          label: 'GitHub',
          href: 'https://github.com/pimlock/firefox-context-tree',
        },
      ],
      sidebar: [
        {
          label: 'Getting Started',
          items: [
            { label: 'Installation & Quick Start', slug: 'getting-started/installation' },
          ],
        },
        {
          label: 'Guides',
          items: [
            { label: 'Sidebar & Contexts', slug: 'guides/sidebar-and-contexts' },
            { label: 'Command Palette', slug: 'guides/command-palette' },
            { label: 'Keyboard Shortcuts', slug: 'guides/keyboard-shortcuts' },
          ],
        },
        {
          label: 'Integrations',
          items: [
            { label: 'Local CLI & Read-Only Pairing', slug: 'integrations/cli-and-read-only' },
            { label: 'Approved Actions & Automation', slug: 'integrations/actions' },
            { label: 'Alfred Workflow', slug: 'integrations/alfred' },
            { label: 'Import from Sidebery', slug: 'integrations/sidebery-import' },
          ],
        },
        {
          label: 'Reference',
          items: [
            { label: 'Action & Internal API', slug: 'reference/api' },
          ],
        },
      ],
    }),
  ],
});
