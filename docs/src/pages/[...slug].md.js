import { getPages, pageMarkdown } from '../markdown/pages.js';

export const getStaticPaths = async () =>
  (await getPages()).map(page => ({ params: { slug: page.id }, props: { page } }));

export const GET = async ({ props }) =>
  new Response(await pageMarkdown(props.page), { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } });
