import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CT } from '../src/components/landing/product.js';

const render = key => {
  const el = { classList: { add() {} }, innerHTML: '', querySelector: () => ({}) };
  CT.sidebar(el, key);
  return el.innerHTML;
};

test('the demo sidebar shows each note inside its tab row, as the extension does', () => {
  for (const key of Object.keys(CT.contexts)) {
    const html = render(key);
    const notes = CT.flat(CT.contexts[key].tabs).filter(tab => tab.note);
    const inRow = html.match(/<div class="ct-row[^"]*">(?:(?!<\/div>).)*?<p class="ct-note">/g) ?? [];
    assert.equal(inRow.length, notes.length, `${key}: a note sits outside its row`);
    for (const tab of notes) assert.ok(html.includes(`<span>${tab.note}</span>`), `${key}: missing note "${tab.note}"`);
  }
});
