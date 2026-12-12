import { getCollection } from 'astro:content';
import { escapeText, toMarkdown } from './convert.js';

const root = new URL(`${import.meta.env.BASE_URL.replace(/\/$/, '')}/`, import.meta.env.SITE);

const pageUrl = id => new URL(id === 'index' ? '' : `${id}/`, root);

export const absoluteUrl = path => new URL(path, root).href;
export const markdownUrl = id => absoluteUrl(`${id}.md`);

export const getPages = () => getCollection('docs', ({ id, data }) => !data.draft && id !== '404');

/** The whole page as Markdown. Links to other docs pages point to their Markdown versions. */
export async function pageMarkdown({ id, body = '', data, filePath }) {
  const markdownUrls = new Map((await getPages()).map(page => [pageUrl(page.id).pathname, markdownUrl(page.id)]));

  function resolveLink(href) {
    const url = new URL(href, pageUrl(id));
    if (href.startsWith('#') || url.origin !== root.origin) return href;
    const markdown = markdownUrls.get(url.pathname.replace(/\/?$/, '/'));
    return markdown ? markdown + url.hash : url.href;
  }

  const { title, description, hero } = data;
  const actions = hero?.actions.map(({ text, link }) => `- [${escapeText(text)}](${resolveLink(link)})`).join('\n');
  try {
    const parts = [
      `# ${escapeText(title)}`,
      description && `> ${escapeText(description)}`,
      // Starlight renders these two as HTML, which is also valid in Markdown.
      hero?.title && `**${hero.title}**`,
      hero?.tagline,
      actions,
      toMarkdown(body, { resolveLink, mdx: filePath.endsWith('.mdx') }),
    ];
    return `${parts.filter(Boolean).join('\n\n')}\n`;
  } catch (error) {
    throw new Error(`${filePath}: ${error.message}`, { cause: error });
  }
}
