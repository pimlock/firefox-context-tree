import { defineRouteMiddleware } from '@astrojs/starlight/route-data';
import { getPages, markdownUrl } from './markdown/pages.js';

export const onRequest = defineRouteMiddleware(async ({ locals }) => {
  const { entry, head } = locals.starlightRoute;
  const id = entry.id || 'index'; // Starlight gives the landing page an empty ID here.
  if (!(await getPages()).some(page => page.id === id)) return;
  head.push({ tag: 'link', attrs: { rel: 'alternate', type: 'text/markdown', href: markdownUrl(id) } });
});
