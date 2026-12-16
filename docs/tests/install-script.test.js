import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');

test('the site serves scripts/install.sh unchanged at /install.sh', () => {
  assert.equal(read('../dist/install.sh'), read('../../scripts/install.sh'));
});

test('the site deploys again when the install script changes', () => {
  for (const workflow of ['docs.yml', 'docs-preview.yml']) {
    assert.match(read(`../../.github/workflows/${workflow}`), /- "scripts\/install\.sh"/, workflow);
  }
});

test('every install instruction points at the copy on the site', () => {
  const url = 'https://pimlock.github.io/firefox-context-tree/install.sh';
  for (const file of ['../../README.md', '../../scripts/install.sh', '../src/content/docs/integrations/cli-and-read-only.mdx']) {
    const text = read(file);
    assert.ok(text.includes(`curl -fsSL ${url} | sh`), `${file} does not use ${url}`);
    assert.ok(!text.includes('raw.githubusercontent.com'), `${file} still uses raw.githubusercontent.com`);
  }
});
