import { getEntry } from 'astro:content';
import { escapeText } from '../markdown/convert.js';
import { getSections } from '../markdown/llms.js';
import { absoluteUrl, markdownUrl } from '../markdown/pages.js';

export async function GET() {
  const { title, description } = (await getEntry('docs', 'index')).data;
  const sections = (await getSections()).map(({ label, pages }) => {
    const links = pages.map(({ id, data }) => {
      const link = `- [${escapeText(data.title)}](${markdownUrl(id)})`;
      return data.description ? `${link}: ${escapeText(data.description)}` : link;
    });
    return `## ${escapeText(label)}\n\n${links.join('\n')}`;
  });
  const full = `## Optional\n\n- [All pages in one file](${absoluteUrl('llms-full.txt')})`;
  return new Response(`${[`# ${escapeText(title)}`, `> ${escapeText(description)}`, ...sections, full].join('\n\n')}\n`);
}
