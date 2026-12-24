import { markdownToMdast, mdxToMdast } from 'satteri';

const ASIDE_TITLES = { note: 'Note', tip: 'Tip', caution: 'Caution', danger: 'Danger' };

/** Escapes plain text, such as a page title, so that it reads the same in Markdown. */
export const escapeText = text =>
  text.trim().replace(/\s+/g, ' ').replace(/[\\`*[\]<~]|(?<![A-Za-z0-9])_|_(?![A-Za-z0-9])|&(?=#?\w+;)/g, '\\$&');

const prefixLines = (text, prefix) => text.replace(/^.*$/gm, line => (prefix + line).trimEnd());
const aside = (title, content) => prefixLines(`**${title}**\n\n${content}`, '> ');

// Starlight renders the titles of asides and tabs as plain text, and those of cards as HTML.
const COMPONENTS = {
  Aside: ({ type = 'note', title = ASIDE_TITLES[type], content }) => aside(escapeText(title), content),
  Card: ({ title, content }) => `- **${title}**\n\n${prefixLines(content, '  ')}`,
  CardGrid: ({ content }) => content,
  Closing: ({ content }) => content,
  // The descent and its demo animate what the landing page also says in text.
  Descent: () => '',
  HeroDemo: () => '',
  LinkCard: ({ title, description, href }) => `- [${title}](${href})${description ? `: ${description}` : ''}`,
  Shortcut: ({ mac, other }) =>
    !other || mac === other ? `<kbd>${mac}</kbd>` : `<kbd>${mac}</kbd> (macOS) / <kbd>${other}</kbd> (Windows/Linux)`,
  // Astro gives images from src/ a new file name in every build.
  Screenshot: ({ alt }) => `[Image: ${escapeText(alt)}]`,
  Steps: ({ content }) => content,
  TabChaosToOrder: () =>
    '[Visual comparison: a condensed 100-tab browser bar with unreadable favicons versus the same work organized into named contexts, tab groups, nested tab trees, and inline notes]',
  TabItem: ({ label, content }) => `**${escapeText(label)}**\n\n${content}`,
  Tabs: ({ content }) => content,
  br: () => '<br/>',
  details: ({ content }) => content,
  kbd: ({ content }) => `<kbd>${content}</kbd>`,
  p: ({ content }) => content,
  summary: ({ content }) => `**${content}**`,
};

/**
 * Converts the body of a docs page to plain Markdown. Ordinary Markdown is copied from the source as written.
 * Only MDX syntax, asides, images and links change. MDX without a conversion throws, so content is never lost.
 */
export function toMarkdown(body, { resolveLink, mdx = true }) {
  const source = body.replaceAll('\r\n', '\n');
  const parse = mdx ? mdxToMdast : markdownToMdast;
  const startOf = node => node.position.start.offset;
  const endOf = node => node.position.end.offset;

  function fail(what) {
    throw new Error(`Cannot convert ${what} to Markdown. See docs/src/markdown/convert.js.`);
  }

  // The source with each child replaced by its converted version.
  function copy(node) {
    let text = '';
    let offset = startOf(node);
    for (const child of node.children ?? []) {
      text += source.slice(offset, startOf(child)) + convertInPlace(child);
      offset = endOf(child);
    }
    return text + source.slice(offset, endOf(node));
  }

  function convertUrl(node, text, from) {
    const url = resolveLink(node.url);
    if (url === node.url) return text;
    const at = text.indexOf(node.url, from);
    if (at < 0) fail(`the link to ${node.url}`);
    return text.slice(0, at) + url + text.slice(at + node.url.length);
  }

  function convertComponent(node) {
    const component = Object.hasOwn(COMPONENTS, node.name ?? '') && COMPONENTS[node.name];
    if (!component) fail(`<${node.name ?? ''}>`);
    const props = { content: content(node.children) };
    for (const { type, name, value } of node.attributes) {
      if (type !== 'mdxJsxAttribute') fail(`{${value}} in <${node.name}>`);
      if (value !== null && typeof value !== 'string') fail(`the ${name} attribute of <${node.name}>`);
      props[name] = name === 'href' ? resolveLink(value) : value;
    }
    return component(props);
  }

  function convertDirective(node) {
    if (!Object.hasOwn(ASIDE_TITLES, node.name)) fail(`:::${node.name}`);
    const label = node.children.find(child => child.data?.directiveLabel);
    const title = label ? copy(label).slice(1, -1) : ASIDE_TITLES[node.name];
    return aside(title, content(node.children.filter(child => child !== label)));
  }

  // Converted text without the indentation that the node has in the source, or undefined to copy the source.
  function convertNode(node) {
    switch (node.type) {
      case 'mdxjsEsm':
        return '';
      case 'mdxFlowExpression':
      case 'mdxTextExpression':
        if (/^\s*\/\*[^]*\*\/\s*$/.test(node.value)) return '';
        if (/^(['"]) +\1$/.test(node.value)) return node.type === 'mdxTextExpression' ? ' ' : '';
        return fail(`{${node.value}}`);
      case 'mdxJsxFlowElement':
      case 'mdxJsxTextElement':
        return convertComponent(node);
      case 'containerDirective':
        return convertDirective(node);
      case 'image':
        // Astro gives images from src/ a new file name in every build.
        return /^(\/|https?:)/.test(node.url) ? undefined : `[Image: ${node.alt}]`;
    }
  }

  // What precedes the node on its line, with list markers blanked: the prefix of its following lines.
  function linePrefix(node) {
    const start = startOf(node);
    return source.slice(source.lastIndexOf('\n', start - 1) + 1, start).replace(/[^>\s]/g, ' ');
  }

  function convertInPlace(node) {
    const converted = convertNode(node);
    if (converted !== undefined) {
      const [first, ...rest] = converted.split('\n');
      return [first, ...rest.map(line => (linePrefix(node) + line).trimEnd())].join('\n');
    }
    const text = copy(node);
    if (node.type === 'link') {
      const label = node.children.map(convertInPlace).join('');
      return convertUrl(node, text, label.length);
    }
    if (node.type === 'definition') return convertUrl(node, text, text.indexOf(']:'));
    if (node.type === 'image') return convertUrl(node, text, text.lastIndexOf(']('));
    return text;
  }

  function convertBlock(node) {
    const converted = convertNode(node);
    if (converted !== undefined) return converted;
    const [first, ...rest] = convertInPlace(node).split('\n');
    const indentation = new RegExp(`^[ \\t>]{0,${linePrefix(node).length}}`);
    return [first, ...rest.map(line => line.replace(indentation, ''))].join('\n');
  }

  function content(children) {
    let text = '';
    let gap = '';
    let previous;
    children.forEach((node, index) => {
      if (index) gap += source.slice(endOf(children[index - 1]), startOf(node));
      const block = convertBlock(node);
      if (!block) return;
      if (text && gap.includes('\n')) gap = previous === 'LinkCard' && node.name === 'LinkCard' ? '\n' : '\n\n';
      text += text ? gap + block : block;
      gap = '';
      previous = node.name;
    });
    return text.trim();
  }

  return content(parse(source, { features: { directive: true, frontmatter: false } }).children);
}
