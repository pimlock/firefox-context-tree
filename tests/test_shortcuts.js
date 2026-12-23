"use strict";

// Shortcuts from manifest.json that open the command palette on a scope. The fake browserAction follows
// Firefox: a window's popup URL overrides the default one until it is set to null, and the popup that opens
// loads whichever URL is set at that moment.

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const {createFirefox, loadBackground, loadScript, settle} = require("./helpers/firefox");
const {macDefaults, macKey, otherDefaults} = require("./helpers/shortcuts");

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

test("the global keys are near the home row; with Control+Command on macOS and Alt elsewhere (#92)", () => {
  assert.deepEqual(manifest.commands, {
    _execute_browser_action: {
      suggested_key: {default: "Alt+J", mac: "MacCtrl+Command+J"},
      description: "__MSG_commandOpenContexts__",
    },
    "open-command-palette": {
      suggested_key: {default: "Alt+K", mac: "MacCtrl+Command+K"},
      description: "__MSG_commandOpenPalette__",
    },
    "search-tabs": {
      suggested_key: {default: "Alt+L", mac: "MacCtrl+Command+L"},
      description: "__MSG_commandSearchTabs__",
    },
    _execute_sidebar_action: {
      suggested_key: {default: "Alt+Shift+L", mac: "MacCtrl+Command+S"},
      description: "__MSG_commandToggleSidebar__",
    },
    "previous-tab": {
      suggested_key: {default: "Alt+U", mac: "MacCtrl+Command+U"},
      description: "__MSG_commandPreviousTab__",
    },
  });
});

// Of two commands with the same key, Firefox runs the first in the manifest. Someone can have given Alt+U to another
// command before this one had it.
test("the newest global key comes last, so that a key the user chose for another command wins (#165)", () => {
  assert.equal(Object.keys(manifest.commands).at(-1), "previous-tab");
});

const spread = (modifiers, letters, use) => [...letters].map(letter => [macKey(`${modifiers}+${letter}`), use]);

// Keys that a default must never have, because Firefox, Chrome (the experimental build has the same keys) or the
// system uses them.
const TAKEN_ON_MAC = new Map([
  ...spread("Command", "ABCDEFGHIJKLMNOPQRSTUVWXYZ", "Firefox"),
  // Command+Shift+P is New Private Window and is reserved, so an extension never receives it.
  ...spread("Command+Shift", "ABCDEFGHJLNOPRSTWXYZ", "Firefox"),
  ...spread("Command+Shift", "Q", "macOS log out"),
  ...spread("MacCtrl+Shift", "1245", "Firefox profiler, tracer and window recording"),
  ...spread("MacCtrl+Command", "CPWXZ", "Chrome tab groups"),
  ...spread("MacCtrl+Command", "DFQ", "macOS look up, full screen and lock screen"),
]);
const TAKEN_ELSEWHERE = new Map([
  ...spread("Alt+Shift", "ABCDINPRTWXZ", "Chrome"),
  ...spread("Alt", "BDEFHSTV", "Firefox's menus and address bar"),
  // Firefox opens a menu also with Shift: pressed for real, Alt+Shift+S opened History and not the sidebar.
  ...spread("Alt+Shift", "BEFHSTV", "Firefox's menus"),
]);

// Keys that documented web apps use. Firefox doesn't reserve extension shortcuts, so a page sees the keydown first: a
// site that handles the key takes it from the extension (GitHub's palette took Command+Shift+K, #71).
const WEB_APPS_ON_MAC = new Map(
  [
    ["Command+Shift+K", "GitHub command palette (command mode), Slack new message, VS Code delete line"],
    ["Command+Alt+K", "GitHub command palette"],
    ["Command+Alt+P", "Figma run last plugin"],
    ["Alt+Shift+P", "GitHub edit parent issue"],
    ["Command+Shift+Space", "Slack huddle mute, Google Sheets select all, VS Code parameter hints"],
    ["Command+Shift+Comma", "Google Docs decrease font size, VS Code replace with previous value"],
    ["Command+Shift+Period", "Google Docs increase font size, GitHub quote, Linear copy branch name"],
    ["MacCtrl+Shift+K", "Notion previous page in database peek"],
    ["MacCtrl+Command+J", "Google Docs and Slides shrink image"],
    ["MacCtrl+Command+K", "Google Docs and Slides enlarge image, Teams join meeting"],
    ["MacCtrl+Command+L", "Teams chat list"],
    ["MacCtrl+Command+S", "VS Code attach window screenshot"],
  ].map(([key, use]) => [macKey(key), use]),
);
const WEB_APPS_ELSEWHERE = new Map(
  [
    ["Ctrl+Shift+Comma", "Google Docs decrease font size, Confluence subscript"],
    ["Ctrl+Shift+Period", "Google Docs increase font size, GitHub quote, Confluence superscript"],
    ["Ctrl+Shift+S", "Google Docs voice typing, Confluence strikethrough, VS Code save as"],
    ["Alt+Shift+Period", "VS Code auto fix"],
    ["Alt+Period", "Word and Excel ribbon keys"],
    ["Alt+Shift+K", "Google Sheets list of sheets"],
    ["Alt+A", "Figma align left"],
    ["Alt+G", "Google Drive navigation, GitHub jump to line"],
    ["Alt+J", "Notion next page in database peek"],
    ["Alt+K", "Notion previous page in database peek"],
    ["Alt+L", "VS Code find in selection, Figma collapse layers"],
    ["Alt+U", "Outlook print page setup"],
    ["Alt+Shift+S", "Google Sheets sheet menu, Teams decline call"],
  ].map(([key, use]) => [macKey(key), use]),
);
// The clashes the maintainer accepted in #92 and #165.
const ACCEPTED = new Set([
  ...["J", "K", "L", "S"].map(letter => `MacCtrl+Command+${letter}`),
  ...["Alt+J", "Alt+K", "Alt+L", "Alt+U"],
]);

const clashes = (keys, ...uses) =>
  keys
    .filter(([, key]) => !ACCEPTED.has(key))
    .flatMap(([name, key]) =>
      uses.flatMap(map => (map.has(macKey(key)) ? `${name}: ${key} is ${map.get(macKey(key))}` : [])),
    );

test("no global default is a key of Firefox, Chrome or the system, and web app clashes are known ones", () => {
  for (const [name, key] of macDefaults(manifest.commands)) assert.ok(!TAKEN_ON_MAC.has(key), `${name}: ${key}`);
  for (const [name, key] of otherDefaults(manifest.commands)) {
    assert.ok(!TAKEN_ELSEWHERE.has(macKey(key)), `${name}: ${key}`);
  }
  assert.deepEqual(clashes(macDefaults(manifest.commands), WEB_APPS_ON_MAC), []);
  assert.deepEqual(clashes(otherDefaults(manifest.commands), WEB_APPS_ELSEWHERE), []);
});

test("the clash check reads keys as macOS sees them, however they are spelled", () => {
  const found = suggested_key => clashes(macDefaults({palette: {suggested_key}}), TAKEN_ON_MAC, WEB_APPS_ON_MAC);
  assert.match(found({default: "Alt+K", mac: "Ctrl+Shift+K"})[0], /GitHub/);
  assert.match(found({default: "Ctrl+Shift+K"})[0], /GitHub/);
  for (const mac of ["Alt+Command+P", "Alt+Ctrl+P", "Shift+Command+K", "Shift+MacCtrl+K", "Command+MacCtrl+F"]) {
    assert.equal(found({default: "Alt+K", mac}).length, 1, mac);
  }
  assert.equal(macKey("Alt+Ctrl+P"), "Command+Alt+P");
  assert.match(clashes(otherDefaults({palette: {suggested_key: {default: "Alt+F"}}}), TAKEN_ELSEWHERE)[0], /menus/);
});

// Chrome refuses Ctrl or Command together with Alt, and function keys (#92). It also takes at most four suggested keys;
// the Chrome build leaves the rest out.
test("Chrome's manifest rules accept each global default", () => {
  const keys = Object.values(manifest.commands).flatMap(command => Object.values(command.suggested_key));
  for (const key of keys) {
    const modifiers = key.split("+").slice(0, -1);
    assert.match(key, /\+[A-Z0-9]$|\+(Comma|Period)$/);
    assert.ok(modifiers.length <= 2 && modifiers.some(name => name !== "Shift"), key);
    assert.ok(!modifiers.includes("Alt") || modifiers.every(name => name === "Alt" || name === "Shift"), key);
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

test("each page key is Command on macOS and Ctrl elsewhere, as events and aria-keyshortcuts spell it (#92)", () => {
  const {run} = loadScript("shortcuts.js");
  const event = modifiers => ({key: "m", code: "KeyM", shiftKey: true, ...modifiers});
  for (const [mac, key, text, modifiers] of [
    [true, "Shift+Meta+M", "⇧⌘M", {metaKey: true}],
    [false, "Control+Shift+M", "Ctrl+Shift+M", {ctrlKey: true}],
  ]) {
    assert.equal(run(`pageKey("move", ${mac})`), key);
    assert.equal(run(`shortcutText(pageKey("move", ${mac}), ${mac})`), text);
    assert.equal(run(`pageKeyFromEvent(${JSON.stringify(event(modifiers))}, ${mac})`), key);
    assert.equal(run(`pageKeyFromEvent({key: "F2"}, ${mac})`), run(`pageKey("rename", ${mac})`));
    assert.equal(run(`pageKeyFromEvent({key: "F2", shiftKey: true}, ${mac})`), null);
    assert.equal(run(`pageKeyFromEvent({key: "F2", isComposing: true}, ${mac})`), null);
  }
  assert.equal(run('pageKey("pin", true)'), undefined);
  assert.equal(run("shortcutText(treeCloseKey(true), true)"), "⌫");
  assert.equal(run("shortcutText(treeCloseKey(false), false)"), "Del");
});

test("a shortcut's keys are all signs on macOS and all words elsewhere", () => {
  const {run} = loadScript("shortcuts.js");
  const symbols = (shortcut, mac) =>
    run(`shortcutKeys("${shortcut}", ${mac})`)
      .map(key => key.symbol)
      .join(" ");
  assert.equal(symbols("Ctrl+Shift+Period", true), "⇧ ⌘ .");
  assert.equal(symbols("MacCtrl+Alt+Comma", true), "⌃ ⌥ ,");
  assert.equal(symbols("MacCtrl+Command+K", true), "⌃ ⌘ K");
  assert.equal(symbols("Ctrl+Shift+Comma", false), "Ctrl Shift ,");
  assert.equal(symbols("Control+Shift+1", false), "Ctrl Shift 1");
  assert.equal(symbols("Shift+Delete", false), "Shift Del");
  assert.equal(symbols("Shift+Backspace", true), "⇧ ⌫");
  assert.equal(symbols("Control+Enter", false), "Ctrl ↵");
  assert.equal(symbols("Meta+Enter", true), "⌘ ↵");
});
