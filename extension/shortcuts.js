"use strict";

// Opens the palette on a scope. The scope is part of the popup's URL, set only while Firefox opens it, so
// nothing is left for a later opening to pick up if this popup fails to open or closes before it loads.
// openPopup must run inside the user action that called this, so nothing may be awaited before it.
function openPalette(windowId, scope) {
  const setPopup = popup => browser.browserAction.setPopup({windowId, popup}).catch(() => {});
  void setPopup(`contexts.html#${scope}`);
  return browser.browserAction.openPopup({windowId}).finally(() => setPopup(null));
}

function openPaletteMove(windowId, tabIds, includeDescendants = false) {
  const params = new URLSearchParams();
  for (const id of tabIds) params.append("tab", id);
  if (includeDescendants) params.set("descendants", "1");
  return openPalette(windowId, `move?${params}`);
}

// browser.commands reports "Ctrl+Shift+Period"; on macOS, its Ctrl is the Command key.
function commandKeyLabel(shortcut, mac) {
  const labels = {Ctrl: mac ? "Command" : "Ctrl", MacCtrl: "Control", Period: ".", Comma: ","};
  return shortcut
    .split("+")
    .map(key => labels[key] ?? key)
    .join("+");
}

const MAC_KEYS = {
  Control: "⌃",
  Alt: "⌥",
  Shift: "⇧",
  Command: "⌘",
  Up: "↑",
  Down: "↓",
  Left: "←",
  Right: "→",
};

// A shortcut's keys in the order the platform writes them, each with the symbol to show and the name to read out.
// Takes both browser.commands' format and SearchShortcuts'.
function shortcutKeys(shortcut, mac) {
  const aliases = mac ? {Ctrl: "Command", MacCtrl: "Control", Meta: "Command"} : {Control: "Ctrl"};
  const signs = {Period: ".", Comma: ","};
  const names = shortcut.split("+").map(key => aliases[key] ?? signs[key] ?? key);
  if (!mac) return names.map(name => ({name, symbol: name}));
  const order = ["Control", "Alt", "Shift", "Command"];
  const rank = name => (order.indexOf(name) + order.length + 1) % (order.length + 1);
  return names
    .sort((a, b) => rank(a) - rank(b))
    .map(name => ({name: name === "Alt" ? "Option" : name, symbol: MAC_KEYS[name] ?? name}));
}
