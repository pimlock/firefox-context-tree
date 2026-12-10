import { getSections } from '../markdown/llms.js';
import { pageMarkdown } from '../markdown/pages.js';

export async function GET() {
  const pages = (await getSections()).flatMap(section => section.pages);
  return new Response((await Promise.all(pages.map(pageMarkdown))).join('\n'));
}
