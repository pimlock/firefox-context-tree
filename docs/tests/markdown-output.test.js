import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { markdownToMdast } from 'satteri';

const dist = new URL('../dist/', import.meta.url);
const files = readdirSync(fileURLToPath(dist), { recursive: true });
const read = path => readFileSync(new URL(path, dist), 'utf8');

const canonical = html => html.match(/<link rel="canonical" href="([^"]+)"/)[1];
const root = canonical(read('index.html'));

const pages = files
  .filter(path => path.endsWith('.html') && path !== '404.html')
  .map(path => {
    const html = read(path);
    const pageUrl = canonical(html);
    const url = pageUrl === root ? `${root}index.md` : pageUrl.replace(/\/$/, '.md');
    return { html, url, file: url.slice(root.length) };
  });

const nodes = node => [node, ...(node.children ?? []).flatMap(nodes)];

const linksIn = markdown =>
  nodes(markdownToMdast(markdown))
    .filter(node => ['link', 'image', 'definition'].includes(node.type))
    .map(node => node.url);

function assertLinksWork(markdown, name) {
  for (const link of linksIn(markdown)) {
    if (link.startsWith('#')) continue;
    assert.match(link, /^https?:\/\//, `${name} has a relative link: ${link}`);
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
});

test('only published pages have a Markdown version', () => {
  const markdownFiles = files.filter(path => path.endsWith('.md'));
  assert.deepEqual(markdownFiles.sort(), pages.map(page => page.file).sort());
});

test('llms-full.txt contains every page', () => {
  const full = read('llms-full.txt');
  for (const { file } of pages) assert.ok(full.includes(read(file).trim()), `${file} is missing`);
});

for (const { file, html, url } of pages) {
  test(`${file} is readable Markdown`, () => {
    const markdown = read(file);
    const tree = markdownToMdast(markdown);
    assert.match(markdown, /^# \S/);
    assert.ok(tree.children.length > 2, 'has only a title and description');

    for (const node of nodes(tree)) {
      if (node.type !== 'text' && node.type !== 'html') continue;
      assert.doesNotMatch(node.value, /<\/?[A-Za-z]|^(import|export) .*['"{]|\{\/\*|^:::/m, 'has leftover MDX');
    }

    const headings = nodes(tree).filter(node => node.type === 'heading' && node.depth > 1);
    const htmlHeadings = html.match(/class="sl-heading-wrapper/g) ?? [];
    assert.equal(headings.length, htmlHeadings.length, 'has different headings than the HTML page');

    assertLinksWork(markdown, file);
    assert.ok(html.includes(`<link rel="alternate" type="text/markdown" href="${url}"`), 'is not linked from its page');
  });
}
