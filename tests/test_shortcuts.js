"use strict";

// Shortcuts from manifest.json that open the command palette on a scope. The fake browserAction follows
// Firefox: a window's popup URL overrides the default one until it is set to null, and the popup that opens
// loads whichever URL is set at that moment.

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const {createFirefox, loadBackground, loadScript, settle} = require("./helpers/firefox");
const {macDefaults, macKey} = require("./helpers/shortcuts");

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

test("the palette opens with Control+Shift+P on macOS; tab search and the sidebar have no default key", () => {
  assert.deepEqual(manifest.commands, {
    _execute_browser_action: {
      suggested_key: {default: "Ctrl+Shift+Period"},
      description: "__MSG_commandOpenContexts__",
    },
    "open-command-palette": {
      suggested_key: {default: "Ctrl+Shift+Comma", mac: "MacCtrl+Shift+P"},
      description: "__MSG_commandOpenPalette__",
    },
    "search-tabs": {description: "__MSG_commandSearchTabs__"},
    _execute_sidebar_action: {description: "__MSG_commandToggleSidebar__"},
  });
});

// Command+Shift+<letter> keys in Firefox's macOS keyset (browser-sets.inc.xhtml, devtools KeyShortcuts).
// Command+Shift+P is New Private Window and is reserved, so an extension never receives it.
const FIREFOX_MAC_COMMAND_SHIFT_LETTERS = new Set("ABCDEFGHJLNOPRSTWXYZ");

// Control+Shift keys in Firefox's macOS keyset: Control+Shift+Tab (all tabs), Control+Shift+4 (Nightly window
// recording), and devtools' Control+Shift+1/2/5 (profiler and tracer, once their buttons are enabled).
const FIREFOX_MAC_CONTROL_SHIFT_KEYS = new Set(["Tab", "1", "2", "4", "5"]);

test("default shortcuts avoid Firefox's own Command+Shift and Control+Shift shortcuts on macOS", () => {
  for (const [name, key] of macDefaults(manifest.commands)) {
    const command = /^Command\+Shift\+([A-Z])$/.exec(key);
    if (command) assert.ok(!FIREFOX_MAC_COMMAND_SHIFT_LETTERS.has(command[1]), `${name}: ${key} is taken in Firefox`);
    const control = /^MacCtrl\+Shift\+(\w+)$/.exec(key);
    if (control) assert.ok(!FIREFOX_MAC_CONTROL_SHIFT_KEYS.has(control[1]), `${name}: ${key} is taken in Firefox`);
  }
});

// Firefox doesn't reserve extension shortcuts, so a page sees the keydown first. On a clash, a site that handles
// the key takes it from the extension (GitHub's palette took Command+Shift+K, #71), and one that doesn't loses it
// to the extension. These macOS keys are documented shortcuts of popular web apps. Open Contexts still clashes
// with GitHub and Google Docs (#92).
const WEB_APP_MAC_KEYS = new Map(
  [
    ["Command+Shift+K", "GitHub command palette (command mode), Slack new message, VS Code delete line"],
    ["Command+Alt+K", "GitHub command palette"],
    ["Command+Alt+P", "Figma run last plugin"],
    ["Alt+Shift+P", "GitHub edit parent issue"],
    ["Command+Shift+Space", "Slack huddle mute, Google Sheets select all, VS Code parameter hints"],
    ["Command+Shift+Comma", "Google Docs decrease font size, VS Code replace with previous value"],
    ["MacCtrl+Shift+K", "Notion previous page in database peek"],
  ].map(([key, use]) => [macKey(key), use]),
);

function paletteWebAppClash(commands) {
  const [, key] = macDefaults(commands).find(([name]) => name === "open-command-palette") ?? [];
  assert.ok(key, "open-command-palette has no macOS key");
  return WEB_APP_MAC_KEYS.has(key) ? `${key} is used by ${WEB_APP_MAC_KEYS.get(key)}` : null;
}

test("the palette's macOS key isn't a popular web app's shortcut", () => {
  assert.equal(paletteWebAppClash(manifest.commands), null);
});

test("the web app check reads the palette key as macOS sees it", () => {
  const palette = suggested_key => ({"open-command-palette": {suggested_key}});
  assert.match(paletteWebAppClash(palette({default: "Ctrl+Shift+Comma", mac: "Ctrl+Shift+K"})), /GitHub/);
  assert.match(paletteWebAppClash(palette({default: "Ctrl+Shift+K"})), /GitHub/);
  assert.match(paletteWebAppClash(palette({default: "Ctrl+Shift+Comma", mac: "Command+Alt+P"})), /Figma/);
});

test("the web app check compares keys, not how they are spelled", () => {
  const palette = mac => ({"open-command-palette": {suggested_key: {default: "Ctrl+Shift+Comma", mac}}});
  for (const mac of ["Alt+Command+P", "Alt+Ctrl+P", "Shift+Command+K", "Shift+MacCtrl+K"]) {
    assert.ok(paletteWebAppClash(palette(mac)), mac);
  }
  assert.equal(macKey("Alt+Ctrl+P"), "Command+Alt+P");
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

test("openPaletteMove encodes tab IDs and descendants into the popup hash and opens synchronously", async () => {
  const popups = new Map();
  const opened = [];
  let requestedSync = false;
  const browser = {
    browserAction: {
      setPopup: async ({windowId, popup}) => {
        if (popup === null) popups.delete(windowId);
        else popups.set(windowId, popup);
      },
      openPopup: ({windowId}) => {
        requestedSync = true;
        opened.push({windowId, popup: popups.get(windowId)});
        return Promise.resolve();
      },
    },
  };
  const {run} = loadScript("shortcuts.js", {browser, URLSearchParams});
  run('openPaletteMove(7, ["t1"])');
  assert.equal(requestedSync, true);
  await settle();
  assert.deepEqual(opened, [{windowId: 7, popup: "contexts.html#move?tab=t1"}]);
  assert.equal(popups.has(7), false);

  run('openPaletteMove(7, ["t1", "t2"], true)');
  await settle();
  assert.deepEqual(opened[1], {windowId: 7, popup: "contexts.html#move?tab=t1&tab=t2&descendants=1"});
  assert.equal(popups.has(7), false);
});
