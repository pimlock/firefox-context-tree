import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { htmlToHast, markdownToMdast } from 'satteri';
import { movedPages } from '../src/moved.js';

const nodes = node => [node, ...(node.children ?? []).flatMap(nodes)];
const textOf = node =>
  nodes(node)
    .filter(({ type }) => type === 'text' || type === 'inlineCode')
    .map(({ value }) => value)
    .join('');

const dist = new URL('../dist/', import.meta.url);
const files = readdirSync(fileURLToPath(dist), { recursive: true });
const read = path => readFileSync(new URL(path, dist), 'utf8');

const content = fileURLToPath(new URL('../src/content/docs/', import.meta.url));
const sources = new Map(
  readdirSync(content, { recursive: true })
    .filter(path => /\.mdx?$/.test(path))
    .map(path => {
      const slug = readFileSync(content + path, 'utf8').match(/^slug:\s*['"]?([^'"\s]+)/m)?.[1];
      return [`${slug ?? path.replace(/(\/index)?\.mdx?$/, '').toLowerCase()}.md`, path];
    }),
);

const canonical = html => html.match(/<link rel="canonical" href="([^"]+)"/)[1];
const root = canonical(read('index.html'));

// Addresses of moved or hidden pages, which only lead to another page.
const isRedirect = path => read(path).includes('http-equiv="refresh"');

const pages = files
  .filter(path => path.endsWith('.html') && path !== '404.html' && !isRedirect(path))
  .map(path => {
    const html = read(path);
    const pageUrl = canonical(html);
    const url = pageUrl === root ? `${root}index.md` : pageUrl.replace(/\/$/, '.md');
    const file = url.slice(root.length);
    const elements = nodes(htmlToHast(html));
    const meta = name =>
      elements.find(({ properties }) => properties?.property === name).properties.content.trim().replace(/\s+/g, ' ');
    const body = elements.find(({ properties }) => properties?.className?.includes('sl-markdown-content'));
    return {
      html,
      url,
      file,
      source: sources.get(file) ?? file,
      title: meta('og:title'),
      description: meta('og:description'),
      hasContent: textOf(body).trim() !== '',
    };
  });

const linksIn = markdown =>
  nodes(markdownToMdast(markdown))
    .filter(node => ['link', 'image', 'definition'].includes(node.type))
    .map(node => node.url);

function assertLinksWork(markdown, name) {
  for (const link of linksIn(markdown)) {
    if (link.startsWith('#')) continue;
    assert.match(link, /^[a-z][a-z0-9+.-]*:/i, `${name} has a relative link: ${link}`);
    if (!link.startsWith(root)) continue;
    const target = new URL(link.slice(root.length).split('#')[0], dist);
    assert.ok(existsSync(target), `${name} has a broken link: ${link}`);
  }
}

test('llms.txt lists the Markdown version of every page once', () => {
  const llms = read('llms.txt');
  const listed = linksIn(llms).filter(link => link.endsWith('.md'));
  assert.ok(pages.length > 1);
  assert.deepEqual(listed.sort(), pages.map(page => page.url).sort());
  assertLinksWork(llms, 'llms.txt');

  const tree = nodes(markdownToMdast(llms));
  for (const { source, title, url } of pages) {
    const link = tree.find(node => node.type === 'link' && node.url === url);
    assert.equal(textOf(link), title, `${source} has a different title in llms.txt`);
  }
  assert.ok(!tree.some(node => node.type === 'html'), 'llms.txt has unescaped HTML');
});

test('redirects lead to a page', () => {
  for (const path of files.filter(file => file.endsWith('.html') && isRedirect(file))) {
    const target = canonical(read(path));
    assert.ok(read(path).includes(`content="0;url=${new URL(target).pathname}"`), `${path} leads away from ${target}`);
    assert.ok(pages.some(page => page.url === target.replace(/\/$/, '.md')), `${path} leads to ${target}, which is no page`);
  }
});

test('only published pages have a Markdown version, and moved ones say where they went', () => {
  const markdownFiles = files.filter(path => path.endsWith('.md'));
  const moved = Object.keys(movedPages).map(page => `${page}.md`);
  assert.deepEqual(markdownFiles.sort(), [...pages.map(page => page.file), ...moved].sort());
  for (const file of moved) {
    assert.ok(linksIn(read(file)).length, `${file} leads nowhere`);
    assertLinksWork(read(file), file);
  }
});

test('llms-full.txt contains every page', () => {
  const full = read('llms-full.txt');
  for (const { file } of pages) assert.ok(full.includes(read(file).trim()), `${file} is missing`);
});

for (const { file, html, url, source, title, description, hasContent } of pages) {
  test(`${source} has a readable Markdown version`, () => {
    const markdown = read(file);
    const tree = markdownToMdast(markdown);
    const [heading, ...body] = tree.children;
    assert.equal(heading.depth, 1);
    assert.equal(textOf(heading), title, `${source} has a different title in ${file}`);
    if (body.length && textOf(body[0]) === description) body.shift();
    assert.ok(body.length || !hasContent, `${source} lost its content in ${file}`);

    // Markdown sources are copied as written. The converter refuses other MDX syntax that it doesn't know.
    const components = nodes(tree).filter(node => node.type === 'html' && /^<\/?[A-Z]/.test(node.value));
    if (!source.endsWith('.md')) {
      assert.deepEqual(components.map(node => node.value), [], `${source} has unconverted components in ${file}`);
    }

    const headings = nodes(tree).filter(node => node.type === 'heading' && node.depth > 1);
    const htmlHeadings = html.match(/class="sl-heading-wrapper[^>]*><h\d id="(?!footnote-label")/g) ?? [];
    assert.equal(headings.length, htmlHeadings.length, `${source} has different headings in ${file}`);

    assertLinksWork(markdown, source);
    assert.ok(html.includes(`<link rel="alternate" type="text/markdown" href="${url}"`), `${source} does not link to ${file}`);
  });
}
