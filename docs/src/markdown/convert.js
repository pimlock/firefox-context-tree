import { markdownToMdast, mdxToMdast } from 'satteri';

const ASIDE_TITLES = { note: 'Note', tip: 'Tip', caution: 'Caution', danger: 'Danger' };

const prefixLines = (text, prefix) => text.replace(/^.*$/gm, line => (prefix + line).trimEnd());
const aside = (title, content) => prefixLines(`**${title}**\n\n${content}`, '> ');

const COMPONENTS = {
  Aside: ({ type = 'note', title = ASIDE_TITLES[type], content }) => aside(title, content),
  Card: ({ title, content }) => `- **${title}**\n\n${prefixLines(content, '  ')}`,
  CardGrid: ({ content }) => content,
  // The demo animates what the landing page already says in text.
  HeroDemo: () => '',
  LinkCard: ({ title, description, href }) => `- [${title}](${href})${description ? `: ${description}` : ''}`,
  Steps: ({ content }) => content,
  TabItem: ({ label, content }) => `**${label}**\n\n${content}`,
  Tabs: ({ content }) => content,
  p: ({ content }) => content,
};

/**
 * Converts the body of a docs page to plain Markdown. Ordinary Markdown is copied from the source as written.
 * Only MDX syntax, asides, images and links change. MDX without a conversion throws, so content is never lost.
 */
export function toMarkdown(source, { resolveLink, mdx = true }) {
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
    for (const { name, value } of node.attributes) {
      if (value !== null && typeof value !== 'string') fail(`the ${name ?? 'spread'} attribute of <${node.name}>`);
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
        return /^\s*\/\*[^]*\*\/\s*$/.test(node.value) ? '' : fail(`{${node.value}}`);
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
