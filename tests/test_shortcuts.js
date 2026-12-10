"use strict";

// Shortcuts from manifest.json that open the command palette on a scope. The fake browserAction follows
// Firefox: a window's popup URL overrides the default one until it is set to null, and the popup that opens
// loads whichever URL is set at that moment.

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const {createFirefox, loadBackground, loadScript, settle} = require("./helpers/firefox");

const manifest = JSON.parse(readFileSync(join(__dirname, "..", "extension", "manifest.json"), "utf8"));

function background() {
  const firefox = createFirefox();
  const popups = new Map();
  const opened = [];
  const state = {opening: async () => {}};
  // What the toolbar button or the Open Contexts shortcut would load now.
  const popupFor = windowId => popups.get(windowId) ?? manifest.browser_action.default_popup;
  firefox.browser.browserAction = {
    setPopup: async ({windowId, popup}) => {
      if (popup === null) popups.delete(windowId);
      else popups.set(windowId, popup);
    },
    openPopup: ({windowId}) => {
      const popup = popupFor(windowId);
      return state.opening().then(() => {
        opened.push({windowId, popup});
      });
    },
  };
  loadBackground(firefox);
  return {
    opened,
    state,
    popupFor,
    storage: firefox.storage,
    press: (name, tab) => firefox.events.commands.onCommand.fire(name, tab),
  };
}

test("the palette opens with Command+Shift+K on macOS; tab search and the sidebar have no default key", () => {
  assert.deepEqual(manifest.commands, {
    _execute_browser_action: {
      suggested_key: {default: "Ctrl+Shift+Period"},
      description: "__MSG_commandOpenContexts__",
    },
    "open-command-palette": {
      suggested_key: {default: "Ctrl+Shift+Comma", mac: "Command+Shift+K"},
      description: "__MSG_commandOpenPalette__",
    },
    "search-tabs": {description: "__MSG_commandSearchTabs__"},
    _execute_sidebar_action: {description: "__MSG_commandToggleSidebar__"},
  });
});

// Command+Shift+<letter> keys in Firefox's macOS keyset (browser-sets.inc.xhtml, devtools KeyShortcuts).
// Command+Shift+P is New Private Window and is reserved, so an extension never receives it.
const FIREFOX_MAC_COMMAND_SHIFT_LETTERS = new Set("ABCDEFGHJLNOPRSTWXYZ");

test("default shortcuts avoid Firefox's own Command+Shift shortcuts on macOS", () => {
  for (const [name, command] of Object.entries(manifest.commands)) {
    const key = command.suggested_key?.mac ?? command.suggested_key?.default;
    if (!key) continue;
    const match = /^(?:Command|Ctrl)\+Shift\+([A-Z])$/.exec(key);
    if (match) assert.ok(!FIREFOX_MAC_COMMAND_SHIFT_LETTERS.has(match[1]), `${name}: ${key} is taken in Firefox`);
  }
});

test("each shortcut opens the palette on its scope in the window where it was pressed", async () => {
  const h = background();
  h.press("search-tabs", {windowId: 7});
  h.press("open-command-palette", {windowId: 8});
  h.press("unknown", {windowId: 9});
  h.press("search-tabs", undefined);
  await settle();
  assert.deepEqual(h.opened, [
    {windowId: 7, popup: "contexts.html#tabs"},
    {windowId: 8, popup: "contexts.html#commands"},
  ]);
});

test("openPopup runs inside the key press, before anything asynchronous", () => {
  const h = background();
  let requested = false;
  h.state.opening = async () => {
    requested = true;
  };
  h.press("search-tabs", {windowId: 7});
  assert.equal(requested, true);
});

test("the next ordinary opening uses the default scope, whether or not the palette opened", async () => {
  const outcomes = {
    opened: async () => {},
    refused: async () => {
      throw new Error("openPopup() cannot be called while another panel is open");
    },
  };
  for (const [outcome, opening] of Object.entries(outcomes)) {
    const h = background();
    h.state.opening = opening;
    h.press("search-tabs", {windowId: 7});
    assert.equal(h.popupFor(8), "contexts.html", `${outcome}: other windows never see the scope`);
    await settle();
    assert.equal(h.popupFor(7), "contexts.html", outcome);
  }
});

test("pressing two shortcuts quickly leaves no scope behind", async () => {
  const h = background();
  h.press("open-command-palette", {windowId: 7});
  h.press("search-tabs", {windowId: 7});
  await settle();
  assert.equal(h.popupFor(7), "contexts.html");
});

test("shortcuts are not counted as actions or as palette command use", async () => {
  const h = background();
  const before = structuredClone(h.storage);
  h.press("search-tabs", {windowId: 7});
  h.press("open-command-palette", {windowId: 7});
  await settle();
  assert.deepEqual(structuredClone(h.storage), before);
});

test("key labels use the platform's modifier names and the typed punctuation", () => {
  const {run} = loadScript("shortcuts.js");
  assert.equal(run('commandKeyLabel("Ctrl+Shift+Period", true)'), "Command+Shift+.");
  assert.equal(run('commandKeyLabel("MacCtrl+Alt+Comma", true)'), "Control+Alt+,");
  assert.equal(run('commandKeyLabel("Ctrl+Shift+F", false)'), "Ctrl+Shift+F");
});
