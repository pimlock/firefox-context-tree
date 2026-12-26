import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { movedAnchors, movedPages } from '../src/moved.js';

const dist = new URL('../dist/', import.meta.url);
const read = page => readFileSync(new URL(`${page}${page && '/'}index.html`, dist), 'utf8');
const hasSection = (html, id) => html.includes(` id="${id}"`);

test('every old page and section still leads somewhere', () => {
  const old = JSON.parse(readFileSync(new URL('./old-anchors.json', import.meta.url), 'utf8'));
  const lost = [];
  for (const [path, sections] of Object.entries(old)) {
    const page = path.replace(/\/$/, '');
    if (!existsSync(new URL(`${path}index.html`, dist))) lost.push(path);
    else for (const id of sections) if (!movedAnchors[page]?.[id] && !hasSection(read(page), id)) lost.push(`${path}#${id}`);
  }
  assert.deepEqual(lost, [], 'add these to src/moved.js');
});

test('what moved leads to a page and a section that exist', () => {
  const targets = [...Object.values(movedPages), ...Object.values(movedAnchors).flatMap(Object.values)];
  const wrong = targets.filter(target => {
    const [page, id] = target.split('#');
    return !existsSync(new URL(`${page}/index.html`, dist)) || movedPages[page] || (id && !hasSection(read(page), id));
  });
  assert.deepEqual(wrong, []);
});

test('a page with moved sections has the script that leads to them, before anything else happens', () => {
  for (const [page, anchors] of Object.entries(movedAnchors)) {
    const html = read(page);
    for (const old of Object.keys(anchors)) {
      assert.ok(html.includes(JSON.stringify(old)), `${page}#${old}`);
      assert.ok(!hasSection(html, old), `${page}#${old} is still a section, so it can't lead away`);
    }
  }
});
