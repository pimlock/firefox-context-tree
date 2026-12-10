import { sidebar } from '../sidebar.js';
import { getPages } from './pages.js';

const slugs = items =>
  items.flatMap(item => (typeof item === 'string' ? item : item.items ? slugs(item.items) : (item.slug ?? [])));

/** Published pages grouped and ordered like the sidebar, with the landing page first and unlisted pages last. */
export async function getSections() {
  const pages = new Map((await getPages()).map(page => [page.id, page]));
  const take = ids =>
    ids.flatMap(id => {
      const page = pages.get(id);
      pages.delete(id);
      return page ?? [];
    });

  return [
    { label: 'Overview', pages: take(['index']) },
    ...sidebar.map(group => ({ label: group.label, pages: take(slugs([group])) })),
    { label: 'Other pages', pages: take([...pages.keys()].sort()) },
  ].filter(section => section.pages.length);
}
