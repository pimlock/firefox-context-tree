"use strict";

// Firefox's container tabs. Firefox owns the containers: their names, colors, icons, and which tab is in which one. A
// tab's container is fixed when the tab opens, so changing it means opening the page again in a new tab.

const NO_CONTAINER = "firefox-default";
// windowId -> how many saved tabs opened there without their container, because it was deleted in Firefox.
const lostContainers = new Map();

async function containerIds() {
  return new Set([NO_CONTAINER, ...(await browser.contextualIdentities.query({})).map(item => item.cookieStoreId)]);
}

async function containerExists(id) {
  return (await containerIds()).has(id);
}

// Opens a saved tab. Firefox refuses a tab in a deleted container, which must not keep a whole context from opening,
// so such a tab opens without a container, and the window's sidebar or palette says so.
async function createInContainer(options) {
  try {
    const tab = await browser.tabs.create(options);
    rememberAddress(tab.id, options.url);
    return tab;
  } catch (error) {
    if (!options.cookieStoreId || (await containerExists(options.cookieStoreId))) throw error;
    const {cookieStoreId: _, ...rest} = options;
    const tab = await browser.tabs.create(rest);
    rememberAddress(tab.id, options.url);
    lostContainers.set(options.windowId, (lostContainers.get(options.windowId) ?? 0) + 1);
    browser.runtime.sendMessage({containersLost: options.windowId}).catch(() => {});
    return tab;
  }
}

// How many tabs lost their container since the last call.
function takeLostContainers(windowId) {
  const tabs = lostContainers.get(windowId) ?? 0;
  lostContainers.delete(windowId);
  return {tabs};
}

function opensInContainer({url}) {
  return url === "about:newtab" || url === "about:blank" || /^https?:/.test(url);
}

// Opens each tab's page again in another container, in the tab's place, and closes the old tab. The new tab becomes
// the same tab of the tree: it keeps the ID, and with it the children, and the name, note, times, and group. Pages
// that Firefox does not open in a container stay as they are, and so do tabs that still wait for their site.
async function reopenInContainer({windowId, tabIds, containerId}) {
  invariant(await containerExists(containerId), "containerMissing");
  const targets = (await liveTabTargets(windowId, tabIds, true)).filter(opensInContainer);
  invariant(targets.length, "containerPages");
  let reopened = 0;
  let loading = 0;
  for (const target of targets) {
    if (target.cookieStoreId === containerId) continue;
    const tab = await browser.tabs.get(target.tabId);
    const address = knownAddress(tab);
    if (awaitsSite(tab) && !address) loading++;
    else if (await replaceTab({...target, url: treeUrl(address ?? tab.url)}, tab.index, windowId, containerId))
      reopened++;
  }
  invariant(reopened || !loading, "containerLoading");
  return {reopened, loading};
}

// A reopened tab that a tab in another container had replaced gets its ID back, and with it its children, and the name,
// note and folding that the other tab had last. It does not if that ID is in use: by an open tab, or by one saved in
// another context. Returns the tab's node.
async function takeBackId(tab, node) {
  const id = await readReplacedId(tab.id);
  if (!id) return node;
  await writeReplacedId(tab.id, null);
  const contextId = await browser.sessions.getWindowValue(tab.windowId, WINDOW_KEY);
  const items = await contexts();
  const others = Object.values(items).filter(context => context.id !== contextId);
  const isUsed = others.some(context => context.tabs.some(saved => saved.id === id));
  if (isUsed || (await openTabNodeIds()).has(id)) return node;
  const last = closedNode(id) ?? items[contextId]?.tabs.find(saved => saved.id === id) ?? node;
  const own = {...node, id, label: last.label, note: last.note, folded: last.folded};
  await writeTabNode(tab.id, own);
  return own;
}

async function replaceTab(target, index, windowId, containerId) {
  const node = await withStoredParent(target, windowId);
  const groups = target.groupId ? await windowGroups(windowId) : [];
  // A page that failed to load shows Firefox's error title, which is not the page's.
  const {pageTitle} = savedTreeNode(target);
  const discarded = target.discarded && !target.active && !target.pinned && /^https?:/.test(target.url);
  const tab = await browser.tabs.create({
    windowId,
    index: index + 1,
    active: target.active,
    pinned: target.pinned,
    cookieStoreId: containerId,
    ...(target.muted && {muted: true}),
    ...(target.url !== "about:newtab" && {url: target.url}),
    ...(discarded && {discarded, title: pageTitle ?? target.url}),
  });
  seedPageTitle(tab.id, target.url, pageTitle);
  if (target.url !== "about:newtab") rememberAddress(tab.id, target.url);
  // Firefox reopens a closed tab with the ID it closed with. So the tab that closes, whichever it is, first gets an ID of
  // its own: it then comes back beside the other one, and does not take over its place and children.
  const ownNode = () => ({...node, id: crypto.randomUUID(), folded: false});
  const keepOldTab = async () => {
    await writeTabNode(tab.id, ownNode()).catch(() => {});
    await writeTabNode(target.tabId, node);
    await writeReplacedId(target.tabId, null).catch(() => {});
    replaceSource(node.id, tab.id, target.tabId);
    if (target.active) await browser.tabs.update(target.tabId, {active: true});
    await browser.tabs.remove(tab.id);
  };
  try {
    if (target.groupId) {
      await applyGroups(windowId, [{tabId: tab.id, groupId: target.groupId}], groups);
      // Firefox expands a collapsed group when a tab opens in it.
      if (groups.some(group => group.id === target.groupId && group.collapsed)) {
        await browser.tabGroups.update(target.groupId, {collapsed: true});
      }
    }
    await writeReplacedId(target.tabId, node.id);
    await writeTabNode(target.tabId, ownNode());
    await writeTabNode(tab.id, node);
    replaceSource(node.id, target.tabId, tab.id);
    await browser.tabs.remove(target.tabId);
  } catch (error) {
    await keepOldTab().catch(() => {});
    throw error;
  }
  // A page can ask before it closes. After "Stay on page" the old tab stays, and the new one is not needed.
  const stayed = !removedTabIds.has(target.tabId) && (await browser.tabs.get(target.tabId).catch(() => null));
  if (stayed) await keepOldTab();
  return !stayed;
}
