"use strict";

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");

const read = file => readFileSync(join(__dirname, "..", file), "utf8");

test("docs use the same artwork as the extension", () => {
  assert.equal(read("docs/src/assets/logo.svg"), read("extension/icon.svg"));
  assert.equal(read("docs/public/favicon.svg"), read("extension/contexts.svg"));
});

test("toolbar and sidebar use the small icon, which adapts to dark themes", () => {
  const manifest = JSON.parse(read("extension/manifest.json"));
  assert.equal(manifest.browser_action.default_icon, "contexts.svg");
  assert.equal(manifest.sidebar_action.default_icon, "contexts.svg");
  assert.match(read("extension/contexts.svg"), /@media \(prefers-color-scheme: dark\)/);
});

test("every gradient and clip path used by the icon is defined in it", () => {
  const icon = read("extension/icon.svg");
  const ids = new Set([...icon.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]));
  const used = [...icon.matchAll(/url\(#([^)]+)\)/g)].map(match => match[1]);
  assert.ok(used.length > 0);
  for (const id of used) assert.ok(ids.has(id), `missing #${id}`);
});
