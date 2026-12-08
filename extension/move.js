"use strict";

async function applyTreeLinks(tree) {
  for (const tab of tree) {
    await writeTabNode(tab.tabId, tab);
  }
}

async function moveNativeTab(tab, windowId, index) {
  const result = await browser.tabs.move(tab.tabId, {windowId, index});
  const moved = Array.isArray(result) ? result[0] : result;
  invariant(moved?.id === tab.tabId && moved.windowId === windowId, "moveFailed", tab.title);
}

// A new, unfocused window bound to a context that is not saved yet. Its blank tab is removed once
// the moved tabs arrive.
async function openNewContextWindow(context) {
  const created = await browser.windows.create({url: "about:blank", focused: false});
  try {
    const [blank] = await browser.tabs.query({windowId: created.id});
    await browser.sessions.setWindowValue(created.id, WINDOW_KEY, context.id);
    return {targetId: created.id, blankId: blank.id};
  } catch (error) {
    await browser.windows.remove(created.id).catch(() => {});
    throw error;
  }
}

async function moveTabs({windowId, contextId, newContextName, tabIds, includeDescendants = false}, follow = false) {
  invariant(Array.isArray(tabIds) && tabIds.length && tabIds.every(id => typeof id === "string"),
    "moveSelection");
  const creating = newContextName !== undefined;
  invariant(creating !== (contextId !== undefined), "moveDestination");
  const items = await contexts();
  const windows = await openWindows();
  const sourceWindow = windows.find(win => win.id === windowId);
  invariant(sourceWindow, "sourceWindowNotFound");
  const destination = creating ? {...namedContext(items, {}, newContextName), tabs: []} : contextById(items, contextId);
  invariant(sourceWindow.contextId !== destination.id, "moveSameContext");
  const source = sourceWindow.contextId ? contextById(items, sourceWindow.contextId) : null;
  const tree = await windowTree(windowId);
  invariant(tabIds.every(id => tree.some(tab => tab.id === id)), "moveTabMissing");
  const {transferred, remaining} = partitionTree(tree, tabIds, includeDescendants === true);
  ensureReopenable(transferred);

  const liveDestination = !creating && windows.find(win => win.contextId === destination.id);
  const destinationTabs = liveDestination ? await windowTree(liveDestination.id) : destination.tabs;
  if (!liveDestination) ensureReopenable(destinationTabs);
  const destinationIds = new Set(destinationTabs.map(tab => tab.id));
  invariant(!transferred.some(tab => destinationIds.has(tab.id)),
    "moveDuplicateTab");

  const {targetId, blankId} = creating ? await openNewContextWindow(destination)
    : {targetId: await openContext(destination, windows, false)};
  const destinationTree = creating ? [] : await windowTree(targetId);
  let pinned = destinationTree.filter(tab => tab.pinned).length;
  let placeholder;
  try {
    if (!remaining.length) placeholder = await browser.tabs.create({windowId, url: "about:blank"});
    for (const tab of transferred) {
      await moveNativeTab(tab, targetId, tab.pinned ? pinned++ : -1);
    }

    await applyTreeLinks(transferred);
    const originalParents = new Map(tree.map(tab => [tab.id, tab.parentId]));
    await applyTreeLinks(remaining.filter(tab => tab.parentId !== originalParents.get(tab.id)));
    const selected = follow || creating ? transferred.find(tab => tab.active) ?? transferred.find(tab => tab.id === tabIds[0])
      : destinationTree.find(tab => tab.active);
    if (selected) await browser.tabs.update(selected.tabId, {active: true});
    if (creating) await browser.tabs.remove(blankId);

    const updated = await capture(destination, targetId, true);
    const next = {...items, [destination.id]: updated.snapshot};
    if (source) {
      const {snapshot} = await capture(source, windowId, true);
      next[source.id] = snapshot ?? {...source, tabs: [], savedAt: new Date().toISOString()};
    }
    await browser.storage.local.set({[DATA_KEY]: next});
  } catch (error) {
    try {
      const targetIds = new Set((await browser.tabs.query({windowId: targetId})).map(tab => tab.id));
      const transferredIds = new Set(transferred.map(tab => tab.tabId));
      for (const [index, tab] of tree.entries()) {
        if (transferredIds.has(tab.tabId) && targetIds.has(tab.tabId)) {
          await moveNativeTab(tab, windowId, index);
        }
      }
      await applyTreeLinks(tree);
      const selected = tree.find(tab => tab.active);
      if (selected) await browser.tabs.update(selected.tabId, {active: true});
      if (placeholder) await browser.tabs.remove(placeholder.id);
      if (creating) await browser.windows.remove(targetId).catch(() => {});
    } catch {
      throw contextTreeError("moveRollbackFailed");
    }
    throw error;
  }
  if (follow) {
    try {
      await browser.windows.update(targetId, {focused: true});
    } catch (error) {
      throw contextTreeError("moveFocusFailed", destination.name, error.message);
    }
  }
  return {moved: transferred.length, contextId: destination.id, windowId: targetId};
}
