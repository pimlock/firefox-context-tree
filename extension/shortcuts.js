"use strict";

// Opens the palette on a scope. The scope is part of the popup's URL, set only while Firefox opens it, so
// nothing is left for a later opening to pick up if this popup fails to open or closes before it loads.
// openPopup must run inside the user action that called this, so nothing may be awaited before it.
function openPalette(windowId, scope) {
  const setPopup = popup => browser.browserAction.setPopup({windowId, popup}).catch(() => {});
  void setPopup(`contexts.html#${scope}`);
  return browser.browserAction.openPopup({windowId}).finally(() => setPopup(null));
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
  Backspace: "⌫",
};
// Keys shown the same way on every platform.
const KEY_SIGNS = {Enter: "↵", "Right Arrow": "→"};

// A shortcut's keys in the order the platform writes them, each with the symbol to show and the name to read out.
// Takes both browser.commands' format, whose Ctrl is the Command key on macOS, and SearchShortcuts'.
function shortcutKeys(shortcut, mac) {
  const aliases = mac ? {Ctrl: "Command", MacCtrl: "Control", Meta: "Command"} : {Control: "Ctrl"};
  const signs = {Period: ".", Comma: ","};
  const names = shortcut.split("+").map(key => aliases[key] ?? signs[key] ?? key);
  if (!mac) return names.map(name => ({name, symbol: name === "Delete" ? "Del" : (KEY_SIGNS[name] ?? name)}));
  const order = ["Control", "Alt", "Shift", "Command"];
  const rank = name => (order.indexOf(name) + order.length + 1) % (order.length + 1);
  return names
    .sort((a, b) => rank(a) - rank(b))
    .map(name => ({name: name === "Alt" ? "Option" : name, symbol: MAC_KEYS[name] ?? KEY_SIGNS[name] ?? name}));
}

// A shortcut in one piece, where key caps don't fit: "⌃⇧P" on macOS and "Ctrl+Shift+P" elsewhere.
function shortcutText(shortcut, mac) {
  return shortcutKeys(shortcut, mac)
    .map(key => key.symbol)
    .join(mac ? "" : "+");
}
