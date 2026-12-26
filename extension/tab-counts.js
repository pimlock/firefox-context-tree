"use strict";

// The four counts of open tabs, shown on the "Your tabs" page and on Settings' Home. Needs i18n.js and tab-stats.js.

// A change waits for quiet, but a page that changes all the time does not hold the others back for longer.
const TAB_COUNTS_REFRESH_MS = 250;
const TAB_COUNTS_LONGEST_WAIT_MS = 1000;

async function readOpenTabs() {
  const reply = await browser.runtime.sendMessage({v: 1, method: "tab.overview"});
  if (!reply?.ok) throw new Error(replyError(reply));
  return reply.result;
}

// Calls show(tabs) now and after the open tabs change, and failed() when they cannot be read.
// With `titles`, a tab's new title counts as a change too, and so does an error page's icon that comes or goes: it tells
// that the page failed to load. Other icons don't, as a page can change its own all the time.
function watchOpenTabs(show, failed = () => {}, {titles = false} = {}) {
  let timer;
  let deadline;
  let reading = false;
  let changedMeanwhile = false;
  const errorIcons = new Set();
  const errorIconChanged = (id, {favIconUrl}) => {
    if (favIconUrl === undefined) return false;
    const shown = String(favIconUrl).startsWith("chrome://global/skin/icons/");
    if (shown === errorIcons.has(id)) return false;
    if (shown) errorIcons.add(id);
    else errorIcons.delete(id);
    return true;
  };
  async function refresh() {
    deadline = undefined;
    // With many tabs, reading them can take longer than the wait.
    if (reading) {
      changedMeanwhile = true;
      return;
    }
    reading = true;
    const tabs = await readOpenTabs().catch(() => null);
    reading = false;
    if (tabs) show(tabs);
    else failed();
    if (!changedMeanwhile) return;
    changedMeanwhile = false;
    later();
  }
  const later = () => {
    clearTimeout(timer);
    const now = Date.now();
    deadline ??= now + TAB_COUNTS_LONGEST_WAIT_MS;
    timer = setTimeout(refresh, Math.max(0, Math.min(TAB_COUNTS_REFRESH_MS, deadline - now)));
  };
  for (const event of ["onCreated", "onRemoved", "onAttached", "onDetached"]) browser.tabs[event].addListener(later);
  browser.tabs.onUpdated.addListener((id, change) => {
    const icon = titles && errorIconChanged(id, change);
    if (icon || "url" in change || "discarded" in change || (titles && "title" in change)) later();
  });
  // A new tab's opening time is stored a moment after the tab appears.
  browser.runtime.onMessage.addListener(message => {
    if (message?.tabNodeChanged !== undefined) later();
  });
  return refresh();
}

function tabCount(count, label, detail) {
  const item = document.createElement("li");
  const number = document.createElement("strong");
  number.className = "tab-count";
  number.textContent = formatNumber(count);
  const name = document.createElement("span");
  name.textContent = label;
  const more = document.createElement("span");
  more.className = "description";
  more.textContent = detail;
  item.append(number, name, more);
  return item;
}

function showTabCounts(list, stats) {
  list.replaceChildren(
    tabCount(stats.open, t("yourTabsOpen"), tp("yourTabsInWindows", stats.windows)),
    tabCount(stats.loaded, t("yourTabsLoaded"), tp("yourTabsUnloaded", stats.open - stats.loaded)),
    tabCount(
      stats.duplicates,
      t("yourTabsDuplicates"),
      stats.duplicates ? tp("yourTabsDuplicatePages", stats.duplicatePages.length) : t("yourTabsNoDuplicates"),
    ),
    tabCount(stats.newThisWeek, t("yourTabsNew"), t("yourTabsNewDescription")),
  );
}

const homeTabCounts = document.getElementById("home-tab-counts");
if (homeTabCounts) watchOpenTabs(tabs => showTabCounts(homeTabCounts, tabStats(tabs, Date.now())));
