"use strict";

const ANALYTICS_KEY = "actionAnalytics.v1";
const ANALYTICS_DAYS = 30;
const ANALYTICS_ACTIONS = new Map([
  ["branch.undo", "Undo close branch"],
  ["context.bind", "Name or save context"],
  ["context.import", "Import context"],
  ["context.open", "Switch context"],
  ["context.park", "Save and close context"],
  ["context.rename", "Rename context"],
  ["context.save", "Save context"],
  ["context.switch", "Save and switch context"],
  ["search-tabs", "Search tabs"],
  ["tab.close", "Close tabs"],
  ["tab.closed.restore", "Restore closed tab"],
  ["tab.duplicate", "Duplicate tabs"],
  ["tab.focus", "Focus tab in sidebar"],
  ["tab.fold", "Fold or unfold branch"],
  ["tab.move", "Move tabs"],
  ["tab.note.set", "Edit tab note"],
  ["tab.open", "Open tab"],
  ["tab.pin", "Pin or unpin tabs"],
  ["tab.place", "Reorder or reparent tab"],
  ["tab.reparent", "Change tab parent"],
  ["tab.reveal", "Reveal tab from search"],
  ["tab.unload", "Unload tabs"],
]);
const TOOL_ANALYTICS_ACTIONS = new Map([
  ["move", "tab.move"], ["close", "tab.close"], ["note", "tab.note.set"], ["reparent", "tab.reparent"],
]);

function analyticsDayKey(date) {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function analyticsDates(days, today = new Date()) {
  return Array.from({length: days}, (_, offset) =>
    new Date(today.getFullYear(), today.getMonth(), today.getDate() - offset));
}

async function readAnalytics() {
  return (await browser.storage.local.get(ANALYTICS_KEY))[ANALYTICS_KEY] ?? {};
}

async function recordAnalytics(action) {
  if (!ANALYTICS_ACTIONS.has(action)) return;
  const today = new Date();
  const day = analyticsDayKey(today);
  const cutoff = analyticsDayKey(analyticsDates(ANALYTICS_DAYS, today).at(-1));
  try {
    const counts = await readAnalytics();
    const recent = Object.fromEntries(Object.entries(counts).filter(([date]) => date >= cutoff));
    const actions = recent[day] ?? {};
    recent[day] = {...actions, [action]: (actions[action] ?? 0) + 1};
    await browser.storage.local.set({[ANALYTICS_KEY]: recent});
  } catch (error) {
    console.warn("Could not record local action analytics.", error);
  }
}
