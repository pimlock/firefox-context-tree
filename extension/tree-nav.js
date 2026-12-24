"use strict";

// Pure keyboard, placement, and positioning model for the sidebar tab tree.
// It has no DOM access so tests can run it directly in Node. Type-ahead needs search-match.js.
// Items describe the visible rows in display order:
//   {id, level (1-based), expandable, expanded, label, pinned}
const TreeNav = (() => {
  function parentIndex(items, index) {
    const level = items[index]?.level;
    for (let i = index - 1; i >= 0; i--) {
      if (items[i].level < level) return i;
    }
    return -1;
  }

  function previousSibling(items, index) {
    const level = items[index].level;
    for (let i = index - 1; i >= 0; i--) {
      if (items[i].level === level) return i;
      if (items[i].level < level) return -1;
    }
    return -1;
  }

  function nextSibling(items, index) {
    const level = items[index].level;
    for (let i = index + 1; i < items.length; i++) {
      if (items[i].level === level) return i;
      if (items[i].level < level) return -1;
    }
    return -1;
  }

  // Maps a keydown to an action. `state` is {items, index, rtl, pageSize, selectionMode, mac}.
  // Returns null for keys the tree leaves to the browser.
  function keyAction(event, state) {
    const {items, rtl = false, pageSize = 10, selectionMode = false, mac = false} = state;
    if (!items.length) return null;
    const index = Math.max(0, Math.min(items.length - 1, state.index ?? 0));
    const item = items[index];
    let key = event.key;
    if (rtl && key === "ArrowLeft") key = "ArrowRight";
    else if (rtl && key === "ArrowRight") key = "ArrowLeft";

    const character = key.length === 1 && key.trim() ? {type: "typeahead", char: key.toLowerCase()} : null;
    // On macOS, Option types characters, such as ł and ó.
    if (mac && character && event.altKey && !event.ctrlKey && !event.metaKey) return character;
    if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey) {
      // Keyboard alternative to dragging. Uses the same placements as a drop.
      if (key === "ArrowUp") {
        const target = previousSibling(items, index);
        return target < 0 ? null : {type: "place", index, target, position: "before"};
      }
      if (key === "ArrowDown") {
        const target = nextSibling(items, index);
        return target < 0 ? null : {type: "place", index, target, position: "after"};
      }
      if (key === "ArrowRight") {
        const target = previousSibling(items, index);
        return target < 0 ? null : {type: "place", index, target, position: "inside"};
      }
      if (key === "ArrowLeft") {
        const target = parentIndex(items, index);
        return target < 0 ? null : {type: "place", index, target, position: "after"};
      }
      return null;
    }
    if (event.altKey || event.ctrlKey || event.metaKey) return null;

    const focus = target =>
      target === index || target < 0
        ? {type: "none"}
        : event.shiftKey
          ? {type: "range", index: target}
          : {type: "focus", index: target};
    switch (key) {
      case "ArrowDown":
        return focus(Math.min(items.length - 1, index + 1));
      case "ArrowUp":
        return focus(Math.max(0, index - 1));
      case "Home":
        return focus(0);
      case "End":
        return focus(items.length - 1);
      case "PageDown":
        return focus(Math.min(items.length - 1, index + pageSize));
      case "PageUp":
        return focus(Math.max(0, index - pageSize));
      case "ArrowRight":
        if (event.shiftKey) return null;
        if (item.expandable && !item.expanded) return {type: "expand", index};
        if (item.expandable && items[index + 1]?.level > item.level) return {type: "focus", index: index + 1};
        return {type: "none"};
      case "ArrowLeft":
        if (event.shiftKey) return null;
        if (item.expandable && item.expanded) return {type: "collapse", index};
        return focus(parentIndex(items, index));
      case "Enter":
        if (event.shiftKey) return null;
        return {type: selectionMode ? "toggle" : "activate", index};
      case " ":
        if (event.shiftKey) return {type: "range", index};
        return {type: selectionMode ? "toggle" : "activate", index};
      case "Escape":
        return selectionMode && !event.shiftKey ? {type: "exit-selection"} : null;
      case "Backspace":
      case "Delete":
        // A Mac keyboard's delete key sends Backspace.
        if (event.shiftKey || (key === "Backspace" && !mac)) return null;
        return {type: "close", index};
    }
    return character;
  }

  // Finds the next row whose label starts with `buffer`, wrapping around.
  // A repeated single character cycles through matches. Polish letters match plain ones too; rows that have them as
  // typed come first.
  function typeahead(items, index, buffer) {
    if (!buffer || !items.length) return -1;
    const typed = buffer.toLowerCase();
    const folded = SearchMatch.fold(buffer);
    const match = typed === folded ? -1 : findPrefix(items, index, typed, label => label.toLowerCase());
    return match >= 0 ? match : findPrefix(items, index, folded, SearchMatch.fold);
  }

  function findPrefix(items, index, text, convert) {
    const repeated = [...text].every(char => char === text[0]);
    const prefix = repeated ? text[0] : text;
    const start = repeated || text.length === 1 ? index + 1 : index;
    for (let step = 0; step < items.length; step++) {
      const i = (start + step) % items.length;
      if (convert(String(items[i].label ?? "").trim()).startsWith(prefix)) return i;
    }
    return -1;
  }

  // Whether `source` may be placed relative to `target`. Mirrors the pinned/unpinned boundary, keeps pinned tabs out of
  // unpinned ones,
  // and prevents dropping a branch into itself. `parentOf(id)` returns the parent ID or null.
  function canPlace(source, target, position, {parentOf, firstUnpinnedId, lastPinnedId}) {
    if (!source || !target) return false;
    for (let id = target.id; id; id = parentOf(id)) {
      if (id === source.id) return false;
    }
    if (position === "inside") return !source.pinned || !!target.pinned;
    if (!!source.pinned === !!target.pinned) return true;
    if (position === "before" && target.id === firstUnpinnedId) return true;
    if (position === "after" && target.id === lastPinnedId) return true;
    return false;
  }

  // Splits a row into before/inside/after zones for a pointer at `offset` within `height`. The edges
  // are a quarter of the title line, so a note under the title widens only the inside zone. `afterPart` makes the bottom
  // edge another part of it.
  function dropZone(offset, height, lineHeight = height, afterPart = 4) {
    return offset < lineHeight / 4 ? "before" : offset >= height - lineHeight / afterPart ? "after" : "inside";
  }

  // Places a menu of the given size at a point, flipping above `flipTop` (or the point) when it
  // would overflow the bottom, and clamping inside the viewport. Returns a max height when the
  // menu is taller than the viewport so it can scroll.
  function menuPosition({x, y, width, height, viewportWidth, viewportHeight, flipTop = y, margin = 3}) {
    const available = Math.max(0, viewportHeight - 2 * margin);
    const maxHeight = height > available ? available : null;
    const used = Math.min(height, available);
    let top = y;
    if (top + used > viewportHeight - margin) {
      const above = flipTop - used;
      top = above >= margin ? above : viewportHeight - margin - used;
    }
    top = Math.max(margin, top);
    let left = x;
    if (left + width > viewportWidth - margin) left = viewportWidth - margin - width;
    left = Math.max(margin, left);
    return {left, top, maxHeight};
  }

  return {keyAction, typeahead, canPlace, dropZone, menuPosition, parentIndex, previousSibling, nextSibling};
})();

if (typeof module === "object" && module.exports) module.exports = TreeNav;
