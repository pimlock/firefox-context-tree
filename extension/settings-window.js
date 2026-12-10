"use strict";

const SETTINGS_PAGES = new Set(["options.html", "events.html", "analytics.html"]);
// A new window's tab can still report about:blank. After a restart, only the URL identifies the window.
let settingsWindowId;
let settingsWindowQueue = Promise.resolve();

async function showSettingsPage(path) {
  const url = browser.runtime.getURL(path);
  const popups = await browser.windows.getAll({windowTypes: ["popup"], populate: true});
  const existing = popups.find(
    win => win.id === settingsWindowId || win.tabs.some(tab => tab.url?.startsWith(browser.runtime.getURL(""))),
  );
  if (existing) {
    try {
      await browser.tabs.update(existing.tabs[0].id, {url});
      await browser.windows.update(existing.id, {
        focused: true,
        ...(existing.state === "minimized" && {state: "normal"}),
      });
      return;
    } catch (error) {
      if (await browser.windows.get(existing.id).catch(() => null)) throw error;
    }
  }
  ({id: settingsWindowId} = await browser.windows.create({url, type: "popup", width: 1100, height: 800}));
}

// Shows Settings, the event log, or analytics in the Settings window, and reuses it if it is open.
// Only normal windows can hold a context, so a popup window changes no tab tree and no action snapshot.
// It has its own queue because a running action holds the mutation queue.
function openSettingsWindow(path) {
  const work = settingsWindowQueue.then(async () => {
    invariant(typeof path === "string" && SETTINGS_PAGES.has(path.split("#")[0]), "unknownMethod");
    await showSettingsPage(path);
  });
  settingsWindowQueue = work.catch(() => {});
  return work;
}
