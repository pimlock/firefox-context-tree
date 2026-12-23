"use strict";

// Opens the palette on a scope. The scope is part of the popup's URL, set only while Firefox opens it, so
// nothing is left for a later opening to pick up if this popup fails to open or closes before it loads.
// openPopup must run inside the user action that called this, so nothing may be awaited before it.
function openPalette(windowId, scope) {
  const setPopup = popup => browser.browserAction.setPopup({windowId, popup}).catch(() => {});
  void setPopup(`contexts.html#${scope}`);
  return browser.browserAction.openPopup({windowId}).finally(() => setPopup(null));
}

// The keys inside the palette and the sidebar. "Mod" is the Command key on macOS and Ctrl elsewhere. Each action of
// tab-actions.js and group-actions.js with a key has its ID here.
const PAGE_KEYS = {
  bookmarks: "Mod+B",
  saved: "Mod+P",
  closed: "Mod+R",
  // Closes a tab or parks a context in the palette. The sidebar's tree has treeCloseKey instead.
  closeResult: "Mod+X",
  descendants: "Mod+D",
  duplicate: "Mod+D",
  rename: "Mod+E",
  "rename-group": "Mod+E",
  note: "Mod+I",
  "group-note": "Mod+I",
  move: "Mod+Shift+M",
  "move-group": "Mod+Shift+M",
  undo: "Mod+Z",
  search: "Mod+F",
};

// Keys that worked before and still do.
const OLD_KEYS = {descendants: "Alt+D"};

// An action's key in the format of shortcutFromEvent and aria-keyshortcuts, or undefined for an action without one.
function pageKey(id, mac) {
  return PAGE_KEYS[id]?.replace(/^Mod\+(Shift\+)?/, mac ? "$1Meta+" : "Control+$1");
}

// The delete key of a Mac keyboard sends Backspace.
function treeCloseKey(mac) {
  return mac ? "Backspace" : "Delete";
}

// The keys the palette has for actions on its results.
function paletteActionKeys(mac) {
  return ["closeResult", "duplicate", "rename", "note", "move"].map(id => pageKey(id, mac));
}

// The keys that move through the palette's results besides the arrows, as in other lists on macOS.
const MAC_ARROWS = {"Control+N": "ArrowDown", "Control+P": "ArrowUp"};

// The palette's own keys. No search source can have one of them.
function paletteKeys(mac) {
  return [...paletteActionKeys(mac), ...(mac ? Object.keys(MAC_ARROWS) : [])];
}

function togglesDescendants(shortcut, mac) {
  return shortcut === pageKey("descendants", mac) || shortcut === OLD_KEYS.descendants;
}

// The letter or digit pressed with its modifiers, or null for any other key and while text is composed. AltGr types
// characters, so it is no modifier here.
function shortcutFromEvent(event) {
  if (event.isComposing || event.getModifierState?.("AltGraph") || !(event.ctrlKey || event.altKey || event.metaKey))
    return null;
  const key =
    /^Digit([0-9])$/.exec(event.code)?.[1] ??
    (/^[a-z0-9]$/i.test(event.key) ? event.key.toUpperCase() : /^Key([A-Z])$/.exec(event.code)?.[1]);
  if (!key) return null;
  return [event.ctrlKey && "Control", event.altKey && "Alt", event.shiftKey && "Shift", event.metaKey && "Meta", key]
    .filter(Boolean)
    .join("+");
}

// Like shortcutFromEvent, with F2 as the other key for renaming.
function pageKeyFromEvent(event, mac) {
  const plain = !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey;
  if (event.key === "F2" && plain && !event.isComposing) return pageKey("rename", mac);
  return shortcutFromEvent(event);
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
// Takes both browser.commands' format, whose Ctrl is the Command key on macOS, and pageKey's.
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

// A shortcut as menus write it: ⇧⌘M on macOS, Ctrl+Shift+M elsewhere.
function shortcutText(shortcut, mac) {
  return shortcutKeys(shortcut, mac)
    .map(key => key.symbol)
    .join(mac ? "" : "+");
}
