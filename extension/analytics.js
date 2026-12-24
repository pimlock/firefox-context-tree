"use strict";

const ANALYTICS_KEY = "actionAnalytics.v1";
const ANALYTICS_DAYS = 30;
// Counted actions and the _locales message key that names each one on the analytics page.
const ANALYTICS_ACTIONS = new Map([
  ["branch.undo", "analyticsActionBranchUndo"],
  ["archive.restore", "analyticsActionArchiveRestore"],
  ["context.archive", "analyticsActionContextArchive"],
  ["context.bind", "analyticsActionContextBind"],
  ["context.create", "analyticsActionContextCreate"],
  ["context.import", "analyticsActionContextImport"],
  ["context.note.set", "analyticsActionContextNoteSet"],
  ["context.open", "analyticsActionContextOpen"],
  ["context.park", "analyticsActionContextPark"],
  ["context.rename", "analyticsActionContextRename"],
  ["context.save", "analyticsActionContextSave"],
  ["context.switch", "analyticsActionContextSwitch"],
  ["search-tabs", "analyticsActionSearchTabs"],
  ["tab.close", "analyticsActionTabClose"],
  ["tab.closed.restore", "analyticsActionTabClosedRestore"],
  ["tab.duplicate", "analyticsActionTabDuplicate"],
  ["tab.focus", "analyticsActionTabFocus"],
  ["tab.fold", "analyticsActionTabFold"],
  ["tab.move", "analyticsActionTabMove"],
  ["tab.mute", "analyticsActionTabMute"],
  ["tab.name.set", "analyticsActionTabNameSet"],
  ["tab.note.set", "analyticsActionTabNoteSet"],
  ["tab.open", "analyticsActionTabOpen"],
  ["tab.pin", "analyticsActionTabPin"],
  ["tab.place", "analyticsActionTabPlace"],
  ["tab.previous", "analyticsActionTabPrevious"],
  ["tab.reload", "analyticsActionTabReload"],
  ["tab.reparent", "analyticsActionTabReparent"],
  ["tab.reveal", "analyticsActionTabReveal"],
  ["tab.unload", "analyticsActionTabUnload"],
]);
const TOOL_ANALYTICS_ACTIONS = new Map([
  ["move", "tab.move"],
  ["close", "tab.close"],
  ["note", "tab.note.set"],
  ["reparent", "tab.reparent"],
  ["archive", "context.archive"],
]);

function analyticsDayKey(date) {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function analyticsDates(days, today = new Date()) {
  return Array.from(
    {length: days},
    (_, offset) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - offset),
  );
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
