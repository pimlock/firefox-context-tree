"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync, readdirSync} = require("node:fs");
const {join} = require("node:path");

const root = join(__dirname, "..");
const read = file => readFileSync(join(root, file), "utf8");
const {overrides} = JSON.parse(read("biome.json"));
const background = JSON.parse(read("extension/manifest.json")).background.scripts.map(file => `extension/${file}`);
const pages = readdirSync(join(root, "extension"))
  .filter(file => file.endsWith(".html"))
  .flatMap(file => [...read(`extension/${file}`).matchAll(/<script src="([^"]+)"/g)])
  .map(([, file]) => `extension/${file}`);

const [backgroundScope, pageScope] = overrides;
const declared = files =>
  new Set(
    files.flatMap(file =>
      [...read(file).matchAll(/^(?:(?:async )?function|const|let|class) (\w+)/gm)].map(([, name]) => name),
    ),
  );

test("Biome treats exactly the manifest's background scripts as the background scope", () => {
  assert.deepEqual(backgroundScope.includes, background);
  assert.deepEqual(pageScope.includes, ["extension/**/*.js", ...background.map(file => `!${file}`)]);
});

// Biome trusts this list, so a stale name would hide calls to a function that no longer exists.
for (const [name, scope, files] of [
  ["background", backgroundScope, background],
  ["page", pageScope, pages],
]) {
  test(`every ${name} global listed in biome.json is declared by a ${name} script`, () => {
    const names = declared(files);
    const missing = scope.javascript.globals.filter(global => global !== "browser" && !names.has(global));
    assert.deepEqual(missing, []);
  });
}
