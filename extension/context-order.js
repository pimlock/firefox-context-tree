"use strict";

// Whether a time is in the future: the computer's clock was ahead then, or is behind now. Nobody can tell which, so what
// is stored stays, and is right again with the clock. A few seconds are no reason to doubt it.
function isAhead(time, now = Date.now()) {
  return time > now + 60000;
}

// Compares two times of use, latest first. One in the future is from before the clock was changed, so it goes after those
// since then. Without any use, it is the last one.
function compareUses(a, b, now = Date.now()) {
  const rank = time => (time > 0 ? (isAhead(time, now) ? 1 : 0) : 2);
  return rank(a) - rank(b) || (b ?? 0) - (a ?? 0);
}

// The order of contexts wherever the user picks one: open before parked, each most recently used first, then by name.
function sortContexts(contexts, language, now = Date.now()) {
  return [...contexts].sort(
    (a, b) =>
      Number(b.windowId !== null) - Number(a.windowId !== null) ||
      compareUses(a.lastUsedAt, b.lastUsedAt, now) ||
      a.name.localeCompare(b.name, language),
  );
}

if (typeof module === "object" && module.exports) module.exports = {compareUses, isAhead, sortContexts};
