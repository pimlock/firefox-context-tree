"use strict";

// The order of contexts wherever the user picks one: open before parked, each most recently used first, then by name.
function sortContexts(contexts, language) {
  return [...contexts].sort(
    (a, b) =>
      Number(b.windowId !== null) - Number(a.windowId !== null) ||
      (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0) ||
      a.name.localeCompare(b.name, language),
  );
}

if (typeof module === "object" && module.exports) module.exports = {sortContexts};
