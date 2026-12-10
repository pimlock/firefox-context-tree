"use strict";

// Opens the palette on a scope. The scope is part of the popup's URL, set only while Firefox opens it, so
// nothing is left for a later opening to pick up if this popup fails to open or closes before it loads.
// openPopup must run inside the user action that called this, so nothing may be awaited before it.
function openPalette(windowId, scope) {
  const setPopup = popup => browser.browserAction.setPopup({windowId, popup}).catch(() => {});
  void setPopup(`contexts.html#${scope}`);
  return browser.browserAction.openPopup({windowId}).finally(() => setPopup(null));
}

// browser.commands reports "Ctrl+Shift+Period"; on macOS, its Ctrl is the Command key.
function commandKeyLabel(shortcut, mac) {
  const labels = {Ctrl: mac ? "Command" : "Ctrl", MacCtrl: "Control", Period: ".", Comma: ","};
  return shortcut
    .split("+")
    .map(key => labels[key] ?? key)
    .join("+");
}
