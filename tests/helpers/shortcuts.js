"use strict";

const MODIFIER_ORDER = ["MacCtrl", "Command", "Alt", "Shift"];

// A manifest key as macOS sees it, spelled one way: Ctrl is the Command key, and modifiers come in a fixed order,
// so "Alt+Ctrl+P" and "Command+Alt+P" are the same key.
function macKey(key) {
  const parts = key.split("+").map(part => (part === "Ctrl" ? "Command" : part));
  const letter = parts.pop();
  parts.sort((a, b) => MODIFIER_ORDER.indexOf(a) - MODIFIER_ORDER.indexOf(b));
  return [...parts, letter].join("+");
}

// Each command's macOS default: its "mac" key, else its "default" key.
function macDefaults(commands) {
  return Object.entries(commands)
    .map(([name, command]) => [name, command.suggested_key?.mac ?? command.suggested_key?.default])
    .filter(([, key]) => key)
    .map(([name, key]) => [name, macKey(key)]);
}

// Each command's default on Windows and Linux.
function otherDefaults(commands) {
  return Object.entries(commands)
    .map(([name, command]) => [name, command.suggested_key?.default])
    .filter(([, key]) => key);
}

module.exports = {macDefaults, macKey, otherDefaults};
