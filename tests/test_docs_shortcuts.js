"use strict";

// The docs name macOS keys in words: "Control+Command+K" in the shortcut table and on the home page. A changed
// default must reach both (the home page kept ⌘⇧K after #71 changed the key).

const assert = require("node:assert/strict");
const {readFileSync, readdirSync} = require("node:fs");
const {join, relative} = require("node:path");
const {test} = require("node:test");
const {loadScript} = require("./helpers/firefox");
const {macDefaults, otherDefaults} = require("./helpers/shortcuts");

const root = join(__dirname, "..");
const manifest = JSON.parse(readFileSync(join(root, "extension", "manifest.json"), "utf8"));

// Earlier macOS keys of the palette and Contexts. Only the pages that explain the change may still name them.
const retired = (modifier, key) =>
  new RegExp(`(?:(?:${modifier})[+\\s-]*(?:Shift|⇧)|(?:Shift|⇧)[+\\s-]*(?:${modifier}))[+\\s-]*${key}`, "i");
const RETIRED_MAC_KEYS = [
  retired("Command|Cmd|⌘", "K\\b"),
  retired("Command|Cmd|⌘", "P\\b"),
  retired("Command|Cmd|⌘", "\\."),
  retired("Control|⌃", "P\\b"),
];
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

test("no page outside the change notes names an earlier macOS key", () => {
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

const shortcuts = "docs/src/content/docs/guides/keyboard-shortcuts.mdx";
const tableRows = path =>
  read(path)
    .split("\n")
    .filter(line => line.startsWith("|"));

test("the shortcut table shows every global key, and the home page the palette's", () => {
  const others = new Map(otherDefaults(manifest.commands));
  const names = {
    _execute_browser_action: "Open **Contexts**",
    "open-command-palette": "**Command palette**",
    "search-tabs": "**Search tabs**",
    _execute_sidebar_action: "**Toggle sidebar**",
  };
  for (const [command, mac] of macDefaults(manifest.commands)) {
    const rows = tableRows(shortcuts).filter(line => line.split("|")[1].includes(names[command]));
    assert.equal(rows.length, 1, `${shortcuts}: expected one row for ${names[command]}`);
    const shown = `<Shortcut mac="${label(mac)}" other="${others.get(command)}" />`;
    assert.ok(rows[0].includes(shown), `${rows[0]} should show ${shown}`);
    if (command === "open-command-palette") assert.ok(read("docs/src/content/docs/index.mdx").includes(shown));
  }
  const keyless = Object.keys(manifest.commands).filter(command => !manifest.commands[command].suggested_key);
  assert.deepEqual(keyless, ["previous-tab"]);
  assert.ok(tableRows(shortcuts).some(line => /^\| \*\*Go to previous tab\*\* .*\| Not set \|$/.test(line)));
});

test("the docs show each key of the palette and the sidebar for both platforms (#92)", () => {
  const {run} = loadScript("shortcuts.js");
  const rows = tableRows(shortcuts).join("\n");
  for (const id of Object.keys(run("PAGE_KEYS"))) {
    const words = {Meta: "Command", Control: "Ctrl"};
    const [mac, other] = [true, false].map(onMac =>
      run(`shortcutKeys(pageKey("${id}", ${onMac}), false)`)
        .map(({name}) => words[name] ?? name)
        .sort((a, b) => (b === "Command") - (a === "Command"))
        .join("+"),
    );
    assert.ok(rows.includes(`<Shortcut mac="${mac}" other="${other}" />`), `${id}: ${mac}, ${other}`);
  }
  const palette = tableRows("docs/src/content/docs/guides/command-palette.mdx").join("\n");
  for (const key of ["B", "P", "R"]) {
    assert.ok(palette.includes(`<Shortcut mac="Command+${key}" other="Ctrl+${key}" />`), key);
  }
});

test("the retired key check catches each spelling", () => {
  for (const line of [
    "Command+Shift+K",
    "Cmd+Shift+K",
    "⌘⇧K",
    "⇧⌘K",
    "Shift-Command-K",
    "Command+Shift+P",
    "Control+Shift+P",
    "⌃⇧P",
    "Command+Shift+.",
  ]) {
    assert.ok(
      RETIRED_MAC_KEYS.some(pattern => pattern.test(withoutKbd(line))),
      line,
    );
  }
  assert.ok(RETIRED_MAC_KEYS.some(pattern => pattern.test(withoutKbd("<kbd>⌘</kbd><kbd>⇧</kbd><kbd>K</kbd>"))));
  for (const line of ["Control+Command+K", "⌃⌘K", "Command+Shift+M", "Command+Shift+Kanban"]) {
    assert.ok(!RETIRED_MAC_KEYS.some(pattern => pattern.test(line)), line);
  }
});
