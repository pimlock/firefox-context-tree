import { getCollection } from 'astro:content';
import { movedAnchors, movedPages } from '../moved.js';
import { escapeText, toMarkdown } from './convert.js';

const root = new URL(`${import.meta.env.BASE_URL.replace(/\/$/, '')}/`, import.meta.env.SITE);

const pageUrl = id => new URL(id === 'index' ? '' : `${id}/`, root);

export const absoluteUrl = path => new URL(path, root).href;
export const markdownUrl = id => absoluteUrl(`${id}.md`);

export const getPages = () => getCollection('docs', ({ id, data }) => !data.draft && id !== '404');

/** What stands at the Markdown address of a page that is gone: links to the pages that have its content now. */
export async function movedMarkdown(id) {
  const targets = [movedPages[id], ...Object.values(movedAnchors[id] ?? {})].map(target => target.split('#')[0]);
  const pages = new Map((await getPages()).map(page => [page.id, page]));
  const links = [...new Set(targets)].map(target => `- [${escapeText(pages.get(target).data.title)}](${markdownUrl(target)})`);
  return `# This page has moved\n\nIts content is now here:\n\n${links.join('\n')}\n`;
}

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
