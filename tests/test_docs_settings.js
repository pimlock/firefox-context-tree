"use strict";

// The docs' Settings page lists every setting of options.html under the name of its page, with the options to choose
// from, the default keys, and only palette commands that exist.

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const {loadScript, source} = require("./helpers/firefox");
const {readHtml} = require("./helpers/html");
const {macDefaults, otherDefaults} = require("./helpers/shortcuts");

const PAGE = "docs/src/content/docs/reference/settings.mdx";
const docs = readFileSync(join(__dirname, "..", PAGE), "utf8");
const manifest = JSON.parse(source("manifest.json"));
const messages = JSON.parse(source("_locales/en/messages.json"));
const html = readHtml(source("options.html"), "en");
// The text under each `##` heading, by the heading.
const sections = new Map(
  docs
    .split(/^## /m)
    .slice(1)
    .map(section => [section.slice(0, section.indexOf("\n")).trim(), section]),
);
const text = element => element.textContent.trim();
const plain = markdown => markdown.replaceAll("’", "'");

// The name a row shows: its bold text, or the plain text before its control.
function rowTitle(row) {
  const title =
    row.querySelector("strong") ?? row.children.find(({tag, attributes}) => tag === "span" && !attributes.class);
  return title && text(title);
}

// Every row of Settings with something to change, as {section, row, title}.
function settingRows() {
  const panes = html.querySelectorAll(".pane").filter(({id}) => !["home", "welcome"].includes(id));
  return panes.flatMap(pane => {
    const section = text(pane.querySelector("h1"));
    return pane
      .querySelectorAll(".row")
      .filter(row => row.querySelector("input, select, output, button") && rowTitle(row))
      .map(row => ({section, row, title: rowTitle(row)}));
  });
}

test("every setting is on the docs' Settings page", () => {
  const rows = settingRows();
  assert.ok(rows.length > 15, `found only ${rows.length} settings in options.html`);
  const missing = rows.flatMap(({section, row, title}) =>
    [title, ...row.querySelectorAll("option").map(text)]
      .filter(name => {
        const inTable = `**${name}**`;
        // The default can be named in its own column only.
        return !sections.get(section)?.includes(inTable) && !sections.get(section)?.includes(`| ${name} |`);
      })
      .map(name => `${section}: ${name}`),
  );
  assert.deepEqual(missing, [], `add these to ${PAGE}`);
});

test("the access of each tool is on the docs' Settings page", () => {
  const names = [
    ...source("client-settings.js").matchAll(/\bt\("((?:scope|access|actionCapability|clientMay|clientSkipA)\w*)"/g),
  ];
  assert.ok(names.length > 8);
  const missing = names
    .map(([, key]) => messages[key].message)
    .filter(name => !sections.get("Tools and agents").includes(`**${name}**`));
  assert.deepEqual(missing, [], `add these to ${PAGE}`);
});

test("the docs' Settings page names only settings and palette commands that exist", () => {
  const known = new Set(Object.values(messages).map(({message}) => plain(message)));
  const tables = docs.split("\n").filter(line => line.startsWith("| **"));
  const unknown = tables.flatMap(line => {
    const cells = line.split(" | ");
    const palette = cells.length > 3 ? cells.at(-1) : "";
    return [cells[0], palette]
      .flatMap(cell => [...cell.matchAll(/\*\*(.+?)\*\*/g)])
      .map(([, name]) => name)
      .filter(name => !known.has(plain(name)));
  });
  assert.deepEqual(unknown, []);
});

test("the docs' Settings page has the default keys", () => {
  const words = {MacCtrl: "Control", Alt: "Option", Meta: "Command"};
  const inWords = key => key.split("+").map(part => words[part] ?? part);
  // The docs write the modifiers in another order.
  const same = (key, parts) => assert.deepEqual(key.split("+").sort(), [...parts].sort());
  const keysOf = title => {
    const row = docs.split("\n").find(line => line.startsWith(`| **${title}** |`) && line.includes("<Shortcut"));
    assert.ok(row, `no key for ${title}`);
    const [, mac, other] = row.match(/<Shortcut mac="([^"]+)" other="([^"]+)"/);
    return {mac, other};
  };
  const others = new Map(otherDefaults(manifest.commands));
  for (const [name, key] of macDefaults(manifest.commands)) {
    const row = html.querySelectorAll("[data-command]").find(({dataset}) => dataset.command === name);
    const shown = keysOf(rowTitle(row));
    same(shown.mac, inWords(key));
    same(shown.other, others.get(name).split("+"));
  }
  const {run} = loadScript("shortcuts.js");
  const pageKey = (id, mac) => run(`pageKey("${id}", ${mac})`);
  for (const [source, title] of [
    ["bookmarks", messages.searchSourceBookmarks.message],
    ["saved", messages.searchSourceSaved.message],
    ["closed", messages.searchSourceClosed.message],
  ]) {
    const shown = keysOf(title);
    same(shown.mac, inWords(pageKey(source, true)));
    same(shown.other, pageKey(source, false).replace("Control", "Ctrl").split("+"));
  }
});
