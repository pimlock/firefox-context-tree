import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const dist = new URL('../dist/', import.meta.url);
const html = readFileSync(new URL('index.html', dist), 'utf8');
const base = new URL(html.match(/<link rel="canonical" href="([^"]+)"/)[1]).pathname;

const attributes = name => [...html.matchAll(new RegExp(`\\s${name}="([^"]+)"`, 'g'))].map(match => match[1]);
const inDist = path => {
  const file = path.slice(base.length).split('#')[0];
  return existsSync(fileURLToPath(new URL(file.endsWith('/') || !file ? `${file}index.html` : file, dist)));
};

test('the home page is the forest descent with the product demo on the forest floor', () => {
  for (const part of ['class="ct-home', 'class="ct-stage', 'class="ct-bar', 'class="ct-more']) {
    assert.ok(html.includes(part), `index.html is missing ${part}`);
  }
  const floor = html.indexOf('ct-beat ct-floor');
  assert.ok(floor > 0, 'index.html has no forest floor');
  assert.ok(html.indexOf('aria-label="Context Tree product demo"', floor) > floor, 'the demo is not on the forest floor');
  assert.equal(html.match(/aria-label="Context Tree product demo"/g).length, 1, 'the demo appears more than once');
});

test('every image and local link on the home page exists in the build', () => {
  const local = [...attributes('src'), ...attributes('href')].filter(url => url.startsWith(base));
  assert.ok(local.some(url => url.endsWith('.webp')), 'no scene artwork found');
  for (const url of local) assert.ok(inDist(url), `${url} is not in the build`);
});

test('the home page loads its fonts from the site itself', () => {
  assert.ok(!/fonts\.(googleapis|gstatic)\.com/.test(html), 'index.html loads fonts from Google');
});

test('the top bar shows from the first screen, not only after scrolling', () => {
  const css = [html, ...[...html.matchAll(/href="([^"]+\.css)"/g)].map(m => readFileSync(fileURLToPath(new URL(m[1].slice(base.length), dist)), 'utf8'))].join('\n');
  const rules = [...css.matchAll(/\.ct-bar\{([^}]*)\}/g)].map(match => match[1]);
  assert.ok(rules.length > 0, 'no .ct-bar rule found');
  for (const rule of rules) {
    assert.ok(!/opacity:0(?![.\d])|visibility:hidden/.test(rule), `.ct-bar starts hidden: ${rule}`);
  }
});
