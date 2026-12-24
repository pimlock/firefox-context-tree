"use strict";

// The hints in Settings about keys that open a Firefox menu in some of Firefox's languages (#345), and about keys that
// several commands have (#330).

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const vm = require("node:vm");
const {fakeI18n, pageContext} = require("./helpers/i18n");
const {otherDefaults} = require("./helpers/shortcuts");

const read = file => readFileSync(join(__dirname, "..", file), "utf8");
const {commands} = JSON.parse(read("extension/manifest.json"));
const defaults = otherDefaults(commands);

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
    querySelectorAll: selector => (selector === ".shortcut-settings" ? rows : []),
    getElementById: get,
    addEventListener: (name, listener) => {
      if (name === "visibilitychange") shown = listener;
    },
  };
  const i18n = {...fakeI18n(locale), getUILanguage: () => language};
  // The rows of the page, whose labels have the manifest's descriptions.
  const rows = Object.entries(commands).map(([command, {description}]) => {
    const label = {textContent: i18n.getMessage(/^__MSG_(\w+)__$/.exec(description)[1])};
    const output = element();
    return {dataset: {command}, querySelector: selector => (selector === "output" ? output : label)};
  });
  const browser = {
    i18n,
    storage: {local: {get: async () => ({})}, onChanged: {addListener() {}}},
    commands: {
      getAll: async () => Object.entries(keys).map(([name, shortcut]) => ({name, description: "", shortcut})),
    },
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
  const hint = id => {
    const shown = ["menu-keys-hint", "shared-keys-hint"].filter(name => !get(name).hidden);
    assert.equal(get("edit").attributes["aria-describedby"], shown.join(" ") || undefined);
    const {hidden, textContent} = get(id);
    assert.equal(hidden, !textContent);
    return textContent;
  };
  return {
    hint: () => hint("menu-keys-hint"),
    shared: () => hint("shared-keys-hint"),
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

test("Settings names the commands that share a key, and how to change one, in English and Polish", async () => {
  const page = await settings({language: "en-US"});
  assert.equal(page.shared(), "", "the defaults differ");
  await page.change("search-tabs", "Alt+K");
  assert.equal(
    page.shared(),
    "“Open command palette” and “Search tabs” have the same key, Alt+K, so only one of them works. Choose “Edit in Firefox” to change one.",
  );
  await page.change("previous-tab", "Alt+K");
  assert.match(
    page.shared(),
    /^“Open command palette”, “Search tabs”, and “Go to previous tab” have the same key, Alt\+K,/,
  );
  await page.change("previous-tab", "Alt+Shift+L");
  assert.equal(
    page.shared(),
    "“Open command palette” and “Search tabs” have the same key, Alt+K, so only one of them works. “Toggle sidebar” and “Go to previous tab” have the same key, Alt+Shift+L, so only one of them works. Choose “Edit in Firefox” to change one.",
  );
  await page.change("previous-tab", "");
  await page.change("search-tabs", "");
  assert.equal(page.shared(), "", "commands without a key share nothing");

  const polish = await settings({language: "pl", locale: "pl", keys: {"search-tabs": "F2", "previous-tab": "F2"}});
  assert.equal(
    polish.shared(),
    "„Szukaj kart” i „Przejdź do poprzedniej karty” mają ten sam skrót, F2, więc działa tylko jedno z tych poleceń. Wybierz „Edytuj w Firefoksie”, aby zmienić jeden z nich.",
  );
});

test("a shared key is found however its modifiers are written, and shown as the platform writes it", async () => {
  const shared = async (os, one, other) =>
    (await settings({language: "en-US", os, keys: {"search-tabs": one, "previous-tab": other}})).shared();
  assert.match(await shared("mac", "MacCtrl+Command+K", "Ctrl+MacCtrl+K"), /same key, ⌃⌘K,/);
  assert.match(await shared("mac", "Ctrl+Shift+K", "Command+Shift+K"), /same key, ⇧⌘K,/);
  assert.equal(await shared("mac", "MacCtrl+K", "Ctrl+K"), "", "Control and Command differ");
  assert.match(await shared("win", "Ctrl+Shift+Comma", "Shift+Ctrl+Comma"), /same key, Ctrl\+Shift\+,,/);
  assert.equal(await shared("linux", "Alt+K", "Alt+Shift+K"), "");
});

test("a shared key that opens a Firefox menu has only the hint about the menu", async () => {
  const page = await settings({language: "en-US", keys: {"search-tabs": "Alt+H", "previous-tab": "Alt+H"}});
  assert.equal(page.shared(), "");
  assert.match(page.hint(), /where Alt\+H opens one of its menus/, "the key is named once");
  await page.change("open-command-palette", "Alt+K");
  await page.change("_execute_browser_action", "Alt+K");
  assert.match(page.hint(), /Alt\+H opens/);
  assert.match(page.shared(), /^“Open command palette” and “Open Contexts” have the same key, Alt\+K,/);
  const mac = await settings({language: "en-US", os: "mac", keys: {"search-tabs": "Alt+H", "previous-tab": "Alt+H"}});
  assert.equal(mac.hint(), "");
  assert.match(mac.shared(), /same key, ⌥H,/);
});
