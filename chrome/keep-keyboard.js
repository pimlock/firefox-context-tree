"use strict";

// Replaces extension/keep-keyboard.js, which recognizes the switch that a close makes by what only Firefox reports.
function keepKeyboard(_windowId, close) {
  return close();
}
