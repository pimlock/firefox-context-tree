import { movedPages } from '../moved.js';
import { getPages, movedMarkdown, pageMarkdown } from '../markdown/pages.js';

export const getStaticPaths = async () => [
  ...(await getPages()).map(page => ({ params: { slug: page.id }, props: { page } })),
  ...Object.keys(movedPages).map(moved => ({ params: { slug: moved }, props: { moved } })),
];

export const GET = async ({ props }) =>
  new Response(await (props.moved ? movedMarkdown(props.moved) : pageMarkdown(props.page)), { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } });
