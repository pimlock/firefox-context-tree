"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync, readdirSync} = require("node:fs");
const {join, relative} = require("node:path");

const root = join(__dirname, "..");
const extension = join(root, "extension");
const files = readdirSync(extension, {recursive: true, withFileTypes: true})
  .filter(entry => entry.isFile())
  .map(entry => relative(extension, join(entry.parentPath, entry.name)));

// The Firefox add-on ships extension/ as it is. The experimental Chrome build adapts it from chrome/, so nothing
// Chrome-specific may live here.
test("extension/ calls only Firefox's browser API, never chrome", () => {
  const offenders = files
    .filter(file => /\.(js|html)$/.test(file))
    .filter(file => /\bchrome\s*\??\.\s*\w/.test(readFileSync(join(extension, file), "utf8")));
  assert.deepEqual(offenders, []);
});

test("extension/ holds none of the files the Chrome build adds", () => {
  const chromeOnly = files.filter(
    file => ["compat.js", "background-sw.js"].includes(file) || file.startsWith("icons/") || file.endsWith(".png"),
  );
  assert.deepEqual(chromeOnly, []);
});

test("extension/ loads no Chrome compatibility layer", () => {
  const loaders = files
    .filter(file => /\.(js|html|json)$/.test(file))
    .filter(file => /compat\.js|background-sw\.js/.test(readFileSync(join(extension, file), "utf8")));
  assert.deepEqual(loaders, []);
});

test("the Firefox manifest stays Manifest V2 with its Gecko ID", () => {
  const manifest = JSON.parse(readFileSync(join(extension, "manifest.json"), "utf8"));
  assert.equal(manifest.manifest_version, 2);
  assert.ok(manifest.browser_specific_settings?.gecko?.id);
  assert.ok(manifest.sidebar_action);
  assert.equal(manifest.key, undefined);
});
