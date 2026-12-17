"use strict";

// Shows a shortcut as one cap per key. Takes the keys from shortcutKeys (shortcuts.js).

function spokenKeys(keys) {
  return keys.map(key => key.name).join(" ");
}

// The keys of a shortcut, one cap each. Screen readers get their names instead of the symbols.
function keyCaps(keys) {
  const caps = document.createElement("span");
  caps.className = "keys";
  caps.setAttribute("role", "img");
  caps.setAttribute("aria-label", spokenKeys(keys));
  for (const {symbol} of keys) {
    const cap = document.createElement("span");
    cap.className = "key";
    cap.textContent = symbol;
    caps.append(cap);
  }
  return caps;
}
