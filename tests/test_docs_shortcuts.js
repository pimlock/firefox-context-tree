"use strict";

// The docs name macOS keys in words: "Control+Shift+P" in the shortcut table and on the home page. A changed
// default must reach both (the home page kept ⌘⇧K after #71 changed the key).

const assert = require("node:assert/strict");
const {readFileSync, readdirSync} = require("node:fs");
const {join, relative} = require("node:path");
const {test} = require("node:test");
const {macDefaults} = require("./helpers/shortcuts");

const root = join(__dirname, "..");
const manifest = JSON.parse(readFileSync(join(root, "extension", "manifest.json"), "utf8"));
const [, macPaletteKey] = macDefaults(manifest.commands).find(([name]) => name === "open-command-palette") ?? [];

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
const withoutKbd = text => text.replace(/<\/kbd><kbd>/g, "+").replace(/<\/?kbd>/g, "");

// Keys come from macDefaults(), so Ctrl is already Command.
function label(key) {
  const names = {MacCtrl: "Control", Alt: "Option"};
  return key
    .split("+")
    .map(part => names[part] ?? part)
    .join("+");
}

// Not one of the words Control, Option, Shift and Command, or a Windows and Linux key without the macOS one beside it.
function unclearMacKeys(line) {
  // The legend for the symbols in Settings and the palette pairs each with its word.
  const text = withoutKbd(line).replace(/⌃ Control|⌥ Option|⇧ Shift|⌘ Command/g, "");
  if (/[⌃⌥⇧⌘]|\bCmd\b|\bOpt\+/.test(text)) return true;
  return /\b(?:Ctrl|Alt)\+/.test(text) && !/\b(?:Control|Option|Command)\+/.test(text);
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

test("the docs name macOS keys in words, also beside each Ctrl or Alt key (#97)", () => {
  const unclear = docFiles(join(root, "docs", "src")).flatMap(file =>
    readFileSync(file, "utf8")
      .split("\n")
      .filter(unclearMacKeys)
      .map(line => `${relative(root, file)}: ${line.trim()}`),
  );
  assert.deepEqual(unclear, []);
  for (const line of ["<kbd>⌃</kbd><kbd>B</kbd>", "**Cmd+B**", "**Alt+D**", "**Ctrl+B** (Control key on macOS too)"]) {
    assert.ok(unclearMacKeys(line), line);
  }
  for (const line of ["**Option+D** (**Alt+D** elsewhere)", "**Shift+F10**", "**Control+B** or **Ctrl+B**"]) {
    assert.ok(!unclearMacKeys(line), line);
  }
});

test("key labels follow macOS", () => {
  assert.equal(label("MacCtrl+Shift+P"), "Control+Shift+P");
  assert.equal(label("Command+Alt+P"), "Command+Option+P");
});

test("the shortcut table and the home page show the palette's macOS key", () => {
  assert.ok(macPaletteKey, "open-command-palette has no macOS key in manifest.json");
  const table = "docs/src/content/docs/guides/keyboard-shortcuts.mdx";
  const rows = read(table)
    .split("\n")
    .filter(line => line.startsWith("|") && line.includes("Command palette"));
  assert.equal(rows.length, 1, `${table}: expected one table row for Command palette, found ${rows.length}`);
  assert.ok(
    rows[0].includes(`mac="${label(macPaletteKey)}"`),
    `${table}: the Command palette row should show mac="${label(macPaletteKey)}": ${rows[0]}`,
  );
  const home = "docs/src/content/docs/index.mdx";
  const homeContent = read(home);
  assert.ok(
    homeContent.includes(`mac="${label(macPaletteKey)}"`),
    `${home}: should show the palette key as ${label(macPaletteKey)}`,
  );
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
