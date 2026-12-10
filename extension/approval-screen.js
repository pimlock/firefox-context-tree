"use strict";

const APPROVAL_SCREEN = "options.html#approval-screen";
const APPROVAL_SCREEN_TIMEOUT_MS = 5000;
let approvalScreenId;
let openingApprovalScreen;

async function createApprovalScreen(url) {
  const before = new Set((await browser.windows.getAll()).map(win => win.id));
  let abandoned = false;
  let timedOut = false;
  let onRemoved;
  let timer;
  const created = browser.windows.create({url, type: "popup", width: 800, height: 800}).then(win => {
    if (abandoned) return browser.windows.remove(win.id);
    approvalScreenId = win.id;
  });
  // Firefox never settles windows.create() if the window closes while it loads.
  const stopped = new Promise(resolve => {
    onRemoved = id => {
      if (!before.has(id)) resolve();
    };
    browser.windows.onRemoved.addListener(onRemoved);
    timer = setTimeout(() => {
      timedOut = true;
      resolve();
    }, APPROVAL_SCREEN_TIMEOUT_MS);
  });
  try {
    await Promise.race([created, stopped]);
  } finally {
    clearTimeout(timer);
    browser.windows.onRemoved.removeListener(onRemoved);
  }
  if (!timedOut) return;
  const slow = (await browser.windows.getAll({windowTypes: ["popup"]})).find(win => !before.has(win.id));
  abandoned = !slow;
  invariant(slow, "approvalScreenTimeout");
  approvalScreenId = slow.id;
}

async function showApprovalScreen() {
  const url = browser.runtime.getURL(APPROVAL_SCREEN);
  const popups = await browser.windows.getAll({windowTypes: ["popup"], populate: true});
  // A window that is still loading reports about:blank. After a restart, only the URL identifies it.
  const existing = popups.find(win =>
    win.tabs.some(tab => tab.url === url || (win.id === approvalScreenId && tab.url === "about:blank")),
  );
  if (existing) {
    try {
      await browser.windows.update(existing.id, {
        focused: true,
        ...(existing.state === "minimized" && {state: "normal"}),
      });
      return;
    } catch (error) {
      if (await browser.windows.get(existing.id).catch(() => null)) throw error;
    }
  }
  await createApprovalScreen(url);
}

// Opens the Write access section of Settings in a popup window, or focuses the one that is open. Only normal
// windows can hold a context, so the popup changes no tab tree and no action snapshot.
function openApprovalScreen() {
  openingApprovalScreen ??= showApprovalScreen().finally(() => {
    openingApprovalScreen = undefined;
  });
  return openingApprovalScreen;
}

// Firefox keeps only a few recently closed windows, so the approval screen must not push out real ones.
async function forgetClosedApprovalScreen() {
  const [closed] = await browser.sessions.getRecentlyClosed({maxResults: 1});
  const tabs = closed?.window?.tabs ?? [];
  if (tabs.length !== 1 || tabs[0].url !== browser.runtime.getURL(APPROVAL_SCREEN)) return;
  await browser.sessions.forgetClosedWindow(closed.window.sessionId);
}
