"use strict";

function partitionTree(tree, tabIds, includeDescendants) {
  const moving = new Set(tabIds);
  const parents = new Map(tree.map(tab => [tab.id, tab.parentId]));
  if (includeDescendants) {
    for (const tab of tree) {
      for (let parent = tab.parentId; parent; parent = parents.get(parent)) {
        if (moving.has(parent)) {
          moving.add(tab.id);
          break;
        }
      }
    }
  }
  const transferred = [];
  const remaining = [];
  for (const tab of tree) {
    const transfers = moving.has(tab.id);
    let parentId = tab.parentId;
    while (parentId && moving.has(parentId) !== transfers) parentId = parents.get(parentId);
    (transfers ? transferred : remaining).push({...tab, parentId});
  }
  return {transferred, remaining};
}

async function applyTreeLinks(tree) {
  for (const tab of tree) {
    await browser.sessions.setTabValue(tab.tabId, TAB_KEY, tabMetadata(tab));
  }
}

async function moveNativeTab(tab, windowId, index) {
  const result = await browser.tabs.move(tab.tabId, {windowId, index});
  const moved = Array.isArray(result) ? result[0] : result;
  invariant(moved?.id === tab.tabId && moved.windowId === windowId, `Firefox could not move "${tab.title}".`);
}

async function moveTabs({windowId, contextId, tabIds, includeDescendants = false}, follow = false) {
  invariant(Array.isArray(tabIds) && tabIds.length && tabIds.every(id => typeof id === "string"),
    "Select at least one tab to move.");
  const items = await contexts();
  const windows = await openWindows();
  const sourceWindow = windows.find(win => win.id === windowId);
  invariant(sourceWindow, "Source window not found.");
  const destination = contextById(items, contextId);
  invariant(sourceWindow.contextId !== destination.id, "Choose another context.");
  const source = sourceWindow.contextId ? contextById(items, sourceWindow.contextId) : null;
  const tree = await windowTree(windowId);
  invariant(tabIds.every(id => tree.some(tab => tab.id === id)), "One of the selected tabs is no longer here.");
  const {transferred, remaining} = partitionTree(tree, tabIds, includeDescendants === true);
  ensureReopenable(transferred);

  const liveDestination = windows.find(win => win.contextId === destination.id);
  const destinationTabs = liveDestination ? await windowTree(liveDestination.id) : destination.tabs;
  if (!liveDestination) ensureReopenable(destinationTabs);
  const destinationIds = new Set(destinationTabs.map(tab => tab.id));
  invariant(!transferred.some(tab => destinationIds.has(tab.id)),
    "The destination already has one of these tabs. Save both windows before trying again.");

  const targetId = await openContext(destination, windows, false);
  const destinationTree = await windowTree(targetId);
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
    const selected = follow ? transferred.find(tab => tab.active) ?? transferred.find(tab => tab.id === tabIds[0])
      : destinationTree.find(tab => tab.active);
    if (selected) await browser.tabs.update(selected.tabId, {active: true});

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
    } catch {
      throw new Error("Firefox could not finish or undo the move. Check both windows before closing them.");
    }
    throw error;
  }
  if (follow) {
    try {
      await browser.windows.update(targetId, {focused: true});
    } catch (error) {
      throw new Error(`Tabs moved to ${destination.name}, but Firefox could not focus its window: ${error.message}`);
    }
  }
  return {moved: transferred.length, contextId: destination.id, windowId: targetId};
}
