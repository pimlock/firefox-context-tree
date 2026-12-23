"use strict";

// The hint in Settings about default keys that open a Firefox menu in some of Firefox's languages (#345).

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const vm = require("node:vm");
const {fakeI18n, pageContext} = require("./helpers/i18n");
const {otherDefaults} = require("./helpers/shortcuts");

const read = file => readFileSync(join(__dirname, "..", file), "utf8");
const defaults = otherDefaults(JSON.parse(read("extension/manifest.json")).commands);

// Settings with these keys, in a Firefox in `language`, whose texts Context Tree shows in `locale`.
async function settings({
  language,
  os = "linux",
  keys = Object.fromEntries(defaults),
  locale = "en",
  table = "extension/menu-keys.js",
}) {
  const elements = new Map();
  const element = () => ({
    dataset: {},
    attributes: {},
    hidden: true,
    textContent: "",
    children: [],
    append() {},
    replaceChildren() {},
    contains: () => false,
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    removeAttribute(name) {
      delete this.attributes[name];
    },
  });
  const get = id => {
    if (!elements.has(id)) elements.set(id, Object.assign(element(), {id}));
    return elements.get(id);
  };
  let shown;
  const document = {
    hidden: false,
    createElement: element,
    querySelectorAll: () => [],
    getElementById: get,
    addEventListener: (name, listener) => {
      if (name === "visibilitychange") shown = listener;
    },
  };
  const browser = {
    i18n: {...fakeI18n(locale), getUILanguage: () => language},
    storage: {local: {get: async () => ({})}, onChanged: {addListener() {}}},
    commands: {getAll: async () => Object.entries(keys).map(([name, shortcut]) => ({name, shortcut}))},
    runtime: {getPlatformInfo: async () => ({os})},
  };
  get("pair-commands").children = [{children: [element(), element()]}, {children: [element(), element()]}];
  const sandbox = pageContext({document, browser});
  for (const file of ["shortcuts.js", "key-caps.js", "host-commands.js", "host-messages.js"]) {
    vm.runInContext(read(`extension/${file}`), sandbox);
  }
  vm.runInContext(read(table), sandbox);
  vm.runInContext(read("extension/options.js"), sandbox);
  const settled = () => new Promise(resolve => setImmediate(resolve));
  await settled();
  assert.equal(get("status").textContent, "");
  return {
    hint: () => {
      const {hidden, textContent} = get("menu-keys-hint");
      assert.equal(get("edit").attributes["aria-describedby"], hidden ? undefined : "menu-keys-hint");
      assert.equal(hidden, !textContent);
      return textContent;
    },
    change: async (name, key) => {
      keys = {...keys, [name]: key};
      shown();
      await settled();
    },
  };
}
const hintIn = async options => (await settings(options)).hint();

test("the hint names each default key that opens a menu in Firefox's language, and how to change it", async () => {
  assert.equal(
    await hintIn({language: "hu"}),
    "Firefox is in a language where Alt+K opens one of its menus, so this shortcut doesn't work. Choose “Edit in Firefox” to set another key.",
  );
  assert.equal(
    await hintIn({language: "de"}),
    "Firefox is in a language where Alt+L and Alt+Shift+L open its menus, so these shortcuts don't work. Choose “Edit in Firefox” to set other keys.",
  );
  assert.match(await hintIn({language: "et"}), /Alt\+J opens/);
  assert.match(await hintIn({language: "da", os: "win"}), /Alt\+U opens/);
  assert.match(await hintIn({language: "af"}), /Alt\+K, Alt\+L, Alt\+Shift\+L, and Alt\+U open/);
  assert.match(await hintIn({language: "de", locale: "pl"}), /Alt\+L i Alt\+Shift\+L otwierają jego menu/);
});

test("regional languages differ, and macOS, English, Polish and the Chrome build have no hint", async () => {
  assert.match(await hintIn({language: "es-ES"}), /Alt\+U/);
  for (const language of ["es-MX", "es-AR", "es-CL", "es", "en-US", "en-GB", "pl"]) {
    assert.equal(await hintIn({language}), "", language);
  }
  assert.equal(await hintIn({language: "de", os: "mac"}), "");
  assert.equal(await hintIn({language: "de", table: "chrome/menu-keys.js"}), "");
});

test("the hint follows the keys that are set, and goes away with the last one", async () => {
  const page = await settings({language: "de"});
  await page.change("_execute_sidebar_action", "Ctrl+Alt+L");
  assert.match(page.hint(), /Alt\+L opens/);
  await page.change("search-tabs", "");
  assert.equal(page.hint(), "");
  await page.change("search-tabs", "Alt+L");
  assert.match(page.hint(), /Alt\+L opens/);
});

test("a key that a user picks is checked against every menu, also in English and Polish", async () => {
  for (const [language, letters] of [
    ["en-US", "BEFHPSTV"],
    ["pl", "CEHNOPWZ"],
  ]) {
    const page = await settings({language});
    for (const letter of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
      await page.change("open-command-palette", `Alt+${letter}`);
      assert.equal(page.hint().includes(`Alt+${letter} opens`), letters.includes(letter), `${language} ${letter}`);
    }
    for (const key of ["Ctrl+Alt+H", "Ctrl+Shift+H", "Alt+1", "Alt+Comma", "F1"]) {
      await page.change("open-command-palette", key);
      assert.equal(page.hint(), "", `${language} ${key}`);
    }
    await page.change("open-command-palette", "Alt+Shift+H");
    assert.match(page.hint(), /Alt\+Shift\+H opens/);
  }
});
