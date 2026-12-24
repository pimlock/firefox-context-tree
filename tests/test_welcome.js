"use strict";

// The Getting started page (extension/welcome.js): the keys in its texts, the step to do next, and the row on Home.

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {loadScript, settle, source} = require("./helpers/firefox");
const {fakeI18n, localeNames} = require("./helpers/i18n");

class Element {
  constructor(tag) {
    Object.assign(this, {tag, children: [], attributes: {}, hidden: false, className: "", text: ""});
  }
  get textContent() {
    return this.text + this.children.map(child => (typeof child === "string" ? child : child.textContent)).join("");
  }
  set textContent(text) {
    this.children = [];
    this.text = text;
  }
  get firstChild() {
    return this.children[0] ?? null;
  }
  append(...children) {
    this.children.push(...children);
  }
  replaceChildren(...children) {
    this.text = "";
    this.children = children;
  }
  setAttribute(name, value) {
    this.attributes[name] = value;
  }
  removeAttribute(name) {
    delete this.attributes[name];
  }
  contains() {
    return false;
  }
  focus() {}
}

const DEFAULT_KEYS = {
  _execute_browser_action: "Alt+J",
  "open-command-palette": "Alt+K",
  _execute_sidebar_action: "Alt+Shift+L",
};

async function welcome({state, keys = DEFAULT_KEYS, platform = "Linux x86_64", locale, language, firefox = true} = {}) {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element("div"));
    return elements.get(id);
  };
  const listeners = {};
  let shortcuts = keys;
  const {run} = loadScript(
    ["shortcuts.js", firefox ? "menu-keys.js" : "../chrome/menu-keys.js", "key-caps.js", "welcome.js"],
    {
      navigator: {platform},
      document: {
        activeElement: null,
        hidden: false,
        createElement: tag => new Element(tag),
        getElementById: get,
        addEventListener: (event, listener) => {
          listeners[event] = listener;
        },
      },
      browser: {
        i18n: {...fakeI18n(locale), ...(language && {getUILanguage: () => language})},
        storage: {
          local: {get: async () => (state ? {"firstRun.v1": state} : {})},
          onChanged: {
            addListener: listener => {
              listeners.storage = listener;
            },
          },
        },
        commands: {getAll: async () => Object.entries(shortcuts).map(([name, shortcut]) => ({name, shortcut}))},
        runtime: {
          getManifest: () => JSON.parse(source("manifest.json")),
          ...(firefox && {getBrowserInfo: async () => ({name: "Firefox"})}),
        },
      },
    },
  );
  await settle();
  const steps = () => run("welcomeSteps");
  return {
    get,
    steps,
    texts: () => steps().map(step => step.textsElement.textContent),
    open: () => steps().findIndex(step => step.details.open),
    change: newValue => listeners.storage({"firstRun.v1": {newValue}}, "local"),
    setKeys: async next => {
      shortcuts = next;
      listeners.visibilitychange();
      await settle();
    },
  };
}

test("each step names the platform's keys, and follows keys the user changed or cleared", async () => {
  const linux = await welcome({state: {done: []}});
  assert.match(linux.texts()[0], /AltK.*Name this window/);
  assert.match(linux.texts()[1], /Hold Ctrl and click/);
  assert.match(linux.texts()[2], /AltShift↑ or AltShift↓/);
  assert.match(linux.texts()[4], /AltJ/);
  assert.match(linux.get("welcome-sidebar").textContent, /AltShiftL/);

  const mac = await welcome({
    state: {done: []},
    platform: "MacIntel",
    keys: {"open-command-palette": "MacCtrl+Ctrl+K"},
  });
  assert.match(mac.texts()[0], /⌃⌘K/);
  assert.match(mac.texts()[1], /Hold ⌘ and click/);
  assert.match(mac.texts()[2], /⌥⇧↑ or ⌥⇧↓/);

  await linux.setKeys({
    "open-command-palette": "Alt+Shift+Y",
    _execute_browser_action: "",
    _execute_sidebar_action: "",
  });
  assert.match(linux.texts()[0], /AltShiftY/);
  assert.match(linux.texts()[4], /Context Tree button \s*in the toolbar/);
  assert.match(linux.get("welcome-sidebar").textContent, /Click Sidebars/);
  await linux.setKeys({});
  assert.match(linux.texts()[1], /click\s+Command palette at the top of the sidebar and choose New child tab/);
});

test("a key that opens a menu in Firefox's language counts as not set", async () => {
  const state = {done: []};
  const sidebar = async options => (await welcome({state, ...options})).get("welcome-sidebar").textContent;
  const german = await welcome({state, language: "de"});
  assert.match(german.get("welcome-sidebar").textContent, /Click Sidebars in Firefox’s toolbar, then Context Tree/);
  assert.match(german.texts()[0], /press AltK/, "Alt+K opens no menu in German");
  assert.match(german.texts()[2], /AltShift↑/, "only letters open menus");
  await german.setKeys({...DEFAULT_KEYS, _execute_sidebar_action: "Alt+Shift+Y"});
  assert.match(german.get("welcome-sidebar").textContent, /Press AltShiftY/);

  const hungarian = await welcome({state, language: "hu"});
  assert.match(hungarian.texts()[0], /click\s+Command palette at the top of the sidebar and choose Name this window/);
  const estonian = await welcome({state, language: "et"});
  assert.match(estonian.texts()[4], /back, click the Context Tree button/);

  for (const language of ["en-US", "pl"]) assert.match(await sidebar({language}), /Press AltShiftL/, language);
  assert.match(await sidebar({language: "de", platform: "MacIntel"}), /Press ⌥⇧L/);
  assert.match(await sidebar({language: "de", firefox: false}), /Press AltShiftL/, "Chrome has no such menus");
});

test("no text is left with an unfilled place, in every language, with and without keys", async () => {
  for (const locale of localeNames()) {
    for (const keys of [DEFAULT_KEYS, {}]) {
      const all = ["name", "child", "move", "tabs", "park"];
      const page = await welcome({state: {done: all}, keys, locale});
      const texts = [...page.texts(), ...["welcome-sidebar", "welcome-complete"].map(id => page.get(id).textContent)];
      for (const text of texts) assert.doesNotMatch(text, /[{}$]|undefined|^\s*$/, `${locale}: ${text}`);
    }
  }
});

test("the first step that is not done is open and current, and moves on only when it is done", async () => {
  const page = await welcome({state: {done: ["name"]}});
  assert.equal(page.open(), 1);
  assert.deepEqual(
    [...page.steps()].map(step => step.summary.attributes["aria-current"]),
    [undefined, "step", undefined, undefined, undefined],
  );
  assert.equal(page.steps()[0].mark.attributes["aria-label"], "Done");
  assert.equal(page.get("welcome-progress").textContent, "1 of 5 done");
  page.steps()[1].details.open = false;
  page.change({done: ["name", "move"]});
  assert.equal(page.open(), -1, "a later step that is done opens nothing");
  page.change({done: ["name", "move", "child"]});
  assert.equal(page.open(), 3);
});

test("the step about Firefox's own tabs comes just before parking, and closes when it is skipped", async () => {
  const page = await welcome({state: {done: ["name", "child", "move"]}});
  assert.deepEqual(
    [...page.steps()].map(({id}) => id),
    ["name", "child", "move", "tabs", "park"],
  );
  assert.equal(page.open(), 3);
  page.change({done: ["name", "child", "move", "park"]});
  assert.equal(page.open(), -1);
  assert.equal(page.steps()[3].summary.attributes["aria-current"], undefined);
  assert.equal(page.get("home-welcome").hidden, false, "it is still there to do");
});

test("Home shows the row only while there are steps to do, and hidden steps offer to come back", async () => {
  const shown = async state => {
    const {get} = await welcome({state});
    return ["home-welcome", "welcome-on", "welcome-off", "welcome-hide"].filter(id => !get(id).hidden);
  };
  assert.deepEqual(await shown(undefined), ["welcome-off", "welcome-hide"], "someone from before this existed");
  assert.deepEqual(await shown({done: ["name"], hidden: true}), ["welcome-off", "welcome-hide"]);
  assert.deepEqual(await shown({done: ["name"]}), ["home-welcome", "welcome-on", "welcome-hide"]);
  assert.deepEqual(await shown({done: ["name", "child", "move", "tabs", "park"]}), ["welcome-on"]);
});

test("a browser other than Firefox has no step about Firefox's own tabs", async () => {
  const {steps, get} = await welcome({state: {done: ["name", "child", "move", "park"]}, firefox: false});
  assert.deepEqual(
    [...steps()].map(({id, number}) => `${number} ${id}`),
    ["1 name", "2 child", "3 move", "4 park"],
  );
  assert.equal(get("welcome-progress").textContent, "4 of 4 done");
});
