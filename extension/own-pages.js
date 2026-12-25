"use strict";

// Opens the extension's own pages again after an update. Firefox closes every loaded tab that shows one when it replaces
// a running extension: group pages, the pages that stand for addresses that extensions can't open, Settings. For the
// user these are tabs like any others.
//
// Only Firefox's list of closed tabs has them. It says when a tab closed, not why. The old version stores the stable ID
// of each tab that the user closes (closedParents), and no longer runs when Firefox closes its pages. So this update
// closed the pages at the end of the list, a moment before this version started, whose IDs are not stored there.
// Firefox reports an update only when it happens while Firefox runs, not at its start.

// The update closes its pages one right after the other.
const UPDATE_CLOSE_GAP_MS = 1000;
// How long before the start of this version it can have closed them, on a slow computer.
const UPDATE_CLOSE_WAIT_MS = 30000;
// Stored while pages are being opened again: when the first of them closed. The next update can interrupt that.
const REOPENING_KEY = "reopeningOwnPages.v1";

const backgroundStartedAt = Date.now();
// Windows in which another tab was shown since this version started.
const shownSinceStart = new Set();
browser.tabs.onActivated.addListener(({windowId}) => shownSinceStart.add(windowId));

// The approval screen has a window of its own, and closes with it.
function isOwnPage(url) {
  return (
    typeof url === "string" &&
    url.startsWith(browser.runtime.getURL("")) &&
    url !== browser.runtime.getURL(APPROVAL_SCREEN)
  );
}

// The own pages that closed last, latest first: {sessionId, windowId, lastAccessed, closedAt}.
async function pagesClosedByUpdate() {
  const closed = (await browser.sessions.getRecentlyClosed({}))
    .flatMap(({tab, lastModified}) =>
      tab?.sessionId && !tab.incognito && isOwnPage(tab.url) ? [{...tab, closedAt: lastModified}] : [],
    )
    // Firefox lists tabs that close in the same millisecond in the order they closed. Their session IDs count up, but
    // those of tabs in a group start earlier.
    .sort((a, b) => b.closedAt - a.closedAt || Number(b.sessionId) - Number(a.sessionId));
  const reopening = (await browser.storage.local.get(REOPENING_KEY))[REOPENING_KEY] ?? Infinity;
  // Firefox can also have quit meanwhile, and then the time is old.
  const interrupted = Math.max(reopening, backgroundStartedAt - 2 * UPDATE_CLOSE_WAIT_MS);
  const pages = [];
  let last = backgroundStartedAt - UPDATE_CLOSE_WAIT_MS + UPDATE_CLOSE_GAP_MS;
  for (const page of closed) {
    if (page.closedAt < last - UPDATE_CLOSE_GAP_MS && page.closedAt < interrupted) break;
    pages.push(page);
    last = page.closedAt;
  }
  return pages;
}

// Firefox counts the current tab as viewed until it closes. When it closed, Firefox showed the tab next to it, which can
// be the next page that the update closed, so the first one of a window counts.
function currentPages(pages) {
  const current = new Map();
  for (const page of pages) {
    if (page.lastAccessed >= page.closedAt - 100) current.set(page.windowId, page.sessionId);
  }
  for (const windowId of shownSinceStart) current.delete(windowId);
  return new Set(current.values());
}

async function reopenOwnPages() {
  await closedParentsLoaded;
  const closedByUser = new Set(closedParents.keys());
  const pages = await pagesClosedByUpdate();
  if (!pages.length) return;
  const current = currentPages(pages);
  await browser.storage.local.set({[REOPENING_KEY]: pages.at(-1).closedAt});
  const collapsed = (await browser.tabGroups.query({})).filter(group => group.collapsed);
  const reopened = [];
  // In the reverse order, each goes back to the place that it had when it closed.
  for (const page of pages) {
    const [viewed] = await browser.tabs.query({windowId: page.windowId, active: true});
    // The window can be closed by now.
    if (!viewed) continue;
    const tab = (await browser.sessions.restore(page.sessionId).catch(() => null))?.tab;
    if (!tab) continue;
    const node = await readTabNode(tab).catch(() => null);
    const isClosedByUser = closedByUser.has(node?.id);
    if (isClosedByUser || !current.has(page.sessionId)) await showViewedAgain(viewed, tab.id);
    if (isClosedByUser) await browser.tabs.remove(tab.id).catch(() => {});
    else reopened.push({id: tab.id, windowId: tab.windowId, nodeId: node?.id});
  }
  // A group opens when Firefox shows one of its tabs.
  for (const {id} of collapsed) await browser.tabGroups.update(id, {collapsed: true}).catch(() => {});
  for (const [windowId, tabs] of Map.groupBy(reopened, tab => tab.windowId)) {
    await regroupOwnPages(windowId, tabs).catch(() => {});
  }
  await browser.storage.local.remove(REOPENING_KEY);
}

// A tab joins its group again by itself, unless the group closed with its last tab. Then only the context has it saved.
async function regroupOwnPages(windowId, tabs) {
  const context = (await contexts())[await contextIdOf(windowId)];
  if (!context?.groups?.length) return;
  const open = new Set((await browser.tabGroups.query({})).map(group => group.id));
  const saved = new Map(context.tabs.map(node => [node.id, node.groupId]));
  const reopened = new Map(tabs.map(({id, nodeId}) => [id, saved.get(nodeId)]));
  const members = (await browser.tabs.query({windowId}))
    .map(({id, pinned}) => ({tabId: id, groupId: pinned ? undefined : reopened.get(id)}))
    .filter(({groupId}) => groupId && !open.has(groupId));
  await applyGroups(windowId, members, context.groups);
}

browser.runtime.onInstalled.addListener(({reason}) => {
  // Chrome forgets a tab's name, note and place in the tree when it closes, so there the user reopens the tabs, as before.
  if (reason !== "update" || !browser.runtime.getBrowserInfo) return;
  void serialize(reopenOwnPages).catch(() => {});
});
