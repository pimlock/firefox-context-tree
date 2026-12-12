"use strict";

// The docs show the palette's macOS key in several spellings: "Control+Shift+P" in text and <kbd> glyphs on the
// home page. A changed default must reach all of them (the home page kept ⌘⇧K after #71 changed the key).

const assert = require("node:assert/strict");
const {readFileSync, readdirSync} = require("node:fs");
const {join, relative} = require("node:path");
const {test} = require("node:test");

const root = join(__dirname, "..");
const manifest = JSON.parse(readFileSync(join(root, "extension", "manifest.json"), "utf8"));
const macPaletteKey = manifest.commands["open-command-palette"].suggested_key.mac;

// Earlier macOS palette keys. Only the pages that explain the change may still name them.
const RETIRED_MAC_KEYS = ["K", "P"].map(
  letter =>
    new RegExp(
      `(?:(?:Command|Cmd|⌘)[+\\s-]*(?:Shift|⇧)|(?:Shift|⇧)[+\\s-]*(?:Command|Cmd|⌘))[+\\s-]*${letter}\\b`,
      "i",
    ),
);
const HISTORY_PAGES = new Set([
  "docs/src/content/docs/help/faq.mdx",
  "docs/src/content/docs/guides/keyboard-shortcuts.mdx",
]);

function docFiles(dir) {
  return readdirSync(dir, {withFileTypes: true}).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return docFiles(path);
    return /\.(?:mdx?|astro)$/.test(entry.name) ? [path] : [];
  });
}

const read = path => readFileSync(join(root, path), "utf8");
const withoutKbd = text => text.replace(/<\/?kbd>/g, "");

function label(key) {
  const names = {MacCtrl: "Control", Ctrl: "Command", Alt: "Option"};
  return key
    .split("+")
    .map(part => names[part] ?? part)
    .join("+");
}

function glyphs(key) {
  const names = {MacCtrl: "⌃", Alt: "⌥", Shift: "⇧", Ctrl: "⌘", Command: "⌘"};
  return key
    .split("+")
    .map(part => names[part] ?? part)
    .join("");
}

test("no page outside the change notes names an earlier macOS palette key", () => {
  const files = [...docFiles(join(root, "docs", "src")), join(root, "CONTRIBUTING.md"), join(root, "README.md")];
  const found = [];
  for (const file of files) {
    const path = relative(root, file);
    if (HISTORY_PAGES.has(path)) continue;
    withoutKbd(readFileSync(file, "utf8"))
      .split("\n")
      .forEach((line, index) => {
        if (RETIRED_MAC_KEYS.some(pattern => pattern.test(line))) found.push(`${path}:${index + 1}: ${line.trim()}`);
      });
  }
  assert.deepEqual(found, []);
});

test("the shortcut table and the home page show the palette's macOS key", () => {
  assert.equal(label("MacCtrl+Shift+P"), "Control+Shift+P");
  assert.equal(glyphs("MacCtrl+Shift+P"), "⌃⇧P");
  assert.ok(
    read("docs/src/content/docs/guides/keyboard-shortcuts.mdx").includes(
      `| Open **Command palette** | **${label(macPaletteKey)}** |`,
    ),
  );
  assert.ok(withoutKbd(read("docs/src/content/docs/index.mdx")).includes(`On a Mac it's ${glyphs(macPaletteKey)}.`));
});

test("the retired key check catches each spelling", () => {
  for (const line of ["Command+Shift+K", "Cmd+Shift+K", "⌘⇧K", "⇧⌘K", "Shift-Command-K", "Command+Shift+P"]) {
    assert.ok(
      RETIRED_MAC_KEYS.some(pattern => pattern.test(withoutKbd(line))),
      line,
    );
  }
  assert.ok(RETIRED_MAC_KEYS.some(pattern => pattern.test(withoutKbd("<kbd>⌘</kbd><kbd>⇧</kbd><kbd>K</kbd>"))));
  for (const line of ["Control+Shift+P", "⌃⇧P", "Command+Shift+.", "Command+Shift+Kanban"]) {
    assert.ok(!RETIRED_MAC_KEYS.some(pattern => pattern.test(line)), line);
  }
});
