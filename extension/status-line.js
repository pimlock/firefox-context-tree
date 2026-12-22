"use strict";

const STATUS_LINE_CLEAR_MS = 8000;

// What a sidebar message can be about: which tabs the window has, in what order and under which parent, whether each
// is muted, unloaded, pinned, folded, named, grouped, or has a note, the groups, and the context's name. Page loads, titles, and switching
// tabs are left out, so they keep a message.
function statusLineSubject(tabs, contextName, groups = []) {
  return JSON.stringify([
    contextName ?? "",
    tabs.map(tab => [
      tab.id,
      tab.parentId ?? null,
      Boolean(tab.muted),
      Boolean(tab.discarded),
      Boolean(tab.pinned),
      Boolean(tab.folded),
      tab.label ?? "",
      tab.note ?? "",
      tab.groupId ?? null,
    ]),
    groups.map(group => [group.id, group.title, group.color, group.collapsed, group.note]),
  ]);
}

// Clears a "done" message once the tree changes in a way it may describe, or after STATUS_LINE_CLEAR_MS but never
// while the pointer rests on it. A notice (an error, or a message asking the user to act) is left for its owner to clear.
// Clearing empties the live region without announcing anything or moving focus.
function createStatusLine(element, {delay = STATUS_LINE_CLEAR_MS, timers = globalThis} = {}) {
  let transient = false;
  let subject;
  let timer;
  let expired = false;
  let hovered = false;

  function clear() {
    timers.clearTimeout(timer);
    transient = false;
    subject = undefined;
    expired = false;
    element.replaceChildren();
    element.classList.remove("status-wraps");
  }

  function shown(kind) {
    timers.clearTimeout(timer);
    transient = kind === "done";
    subject = undefined;
    expired = false;
    if (!transient) return;
    timer = timers.setTimeout(() => {
      expired = true;
      if (!hovered) clear();
    }, delay);
  }

  element.addEventListener("mouseenter", () => {
    hovered = true;
  });
  element.addEventListener("mouseleave", () => {
    hovered = false;
    if (transient && expired) clear();
  });

  return {
    clear,
    // The text is already in the element. kind is "done" or "notice".
    shown,
    // Called after each render. The first render after a message is the state it describes.
    rendered(next) {
      if (!transient) return;
      if (subject === undefined) subject = next;
      else if (next !== subject) clear();
    },
  };
}
