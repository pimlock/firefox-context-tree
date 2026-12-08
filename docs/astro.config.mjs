import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

export default defineConfig({
  site: 'https://pimlock.github.io',
  base: process.env.DOCS_BASE || '/firefox-context-tree',
  integrations: [
    starlight({
      title: 'Context Tree',
      description: 'Tree-style tabs, named windows you can park, and a keyboard-first palette for Firefox. Agents welcome, with your approval.',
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
          label: 'Start here',
          items: [
            { label: 'Why Context Tree?', slug: 'getting-started/why' },
            { label: 'Install & quick start', slug: 'getting-started/installation' },
            { label: 'Core concepts', slug: 'getting-started/concepts' },
          ],
        },
        {
          label: 'Using Context Tree',
          items: [
            { label: 'Sidebar & contexts', slug: 'guides/sidebar-and-contexts' },
            { label: 'Command palette', slug: 'guides/command-palette' },
            { label: 'Import from Sidebery', slug: 'integrations/sidebery-import' },
          ],
        },
        {
          label: 'Work with AI agents',
          items: [
            { label: 'Overview & setup', slug: 'integrations/agents' },
            { label: 'Local CLI & read-only pairing', slug: 'integrations/cli-and-read-only' },
            { label: 'Approved actions', slug: 'integrations/actions' },
          ],
        },
        {
          label: 'Integrations',
          items: [
            { label: 'Alfred workflow', slug: 'integrations/alfred' },
          ],
        },
        {
          label: 'Reference',
          items: [
            { label: 'Keyboard shortcuts', slug: 'guides/keyboard-shortcuts' },
            { label: 'Action & internal API', slug: 'reference/api' },
          ],
        },
        {
          label: 'Help',
          items: [
            { label: 'FAQ & troubleshooting', slug: 'help/faq' },
          ],
        },
      ],
    }),
  ],
});
