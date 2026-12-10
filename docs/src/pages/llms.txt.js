import { getEntry } from 'astro:content';
import { getSections } from '../markdown/llms.js';
import { absoluteUrl, markdownUrl } from '../markdown/pages.js';

export async function GET() {
  const { title, description } = (await getEntry('docs', 'index')).data;
  const sections = (await getSections()).map(({ label, pages }) => {
    const links = pages.map(
      ({ id, data }) => `- [${data.title}](${markdownUrl(id)})${data.description ? `: ${data.description}` : ''}`,
    );
    return `## ${label}\n\n${links.join('\n')}`;
  });
  const full = `## Optional\n\n- [All pages in one file](${absoluteUrl('llms-full.txt')})`;
  return new Response(`${[`# ${title}`, `> ${description}`, ...sections, full].join('\n\n')}\n`);
}
