"use strict";

const BRANCH_UNDO_KEY = "branchUndo.v1";

async function saveBranchUndo(windowId, contextId, tree, tabs, closed) {
  const context = contextId ? (await contexts())[contextId] : null;
  const order = tree.map(({id, parentId, pinned}) => ({id, parentId, pinned}));
  const restoredIds = new Set(tabs.map(tab => tab.id));
  const parents = new Map(order.map(node => [node.id, node.parentId]));
  const links = [];
  for (const tab of tree) {
    if (closed.has(tab.id) || !restoredIds.has(tab.parentId)) continue;
    let promotedParent = tab.parentId;
    while (closed.has(promotedParent)) promotedParent = parents.get(promotedParent);
    links.push({id: tab.id, parentId: tab.parentId, promotedParent});
  }
  await browser.storage.local.set({
    [BRANCH_UNDO_KEY]: {windowId, contextId: contextId ?? null, savedAt: context?.savedAt ?? null,
      order, tabs: tabs.map(({tabId, ...node}) => node), links},
  });
}

function restoredTree(undo, current) {
  const tabs = [...current];
  const known = new Map(current.map(tab => [tab.id, tab.pinned]));
  const archived = new Map(undo.tabs.map(tab => [tab.id, tab]));
  const parents = new Map(undo.order.map(tab => [tab.id, tab.parentId]));
  for (let index = undo.order.length - 1; index >= 0; index--) {
    const {id, pinned} = undo.order[index];
    const node = archived.get(id);
    if (!node || known.has(id)) continue;
    const next = undo.order.slice(index + 1).find(tab => known.get(tab.id) === pinned);
    const previous = undo.order.slice(0, index).findLast(tab => known.get(tab.id) === pinned);
    const position = next ? tabs.findIndex(tab => tab.id === next.id) :
      previous ? tabs.findIndex(tab => tab.id === previous.id) + 1 :
      pinned ? tabs.filter(tab => tab.pinned).length : tabs.length;
    tabs.splice(position, 0, node);
    known.set(id, pinned);
  }
  const originalLinks = new Map(undo.links.map(link => [link.id, link]));
  return tabs.map(tab => {
    const link = originalLinks.get(tab.id);
    let parentId = link && tab.parentId === link.promotedParent ? link.parentId : tab.parentId;
    while (parentId && !known.has(parentId)) parentId = parents.get(parentId);
    return parentId === tab.parentId ? tab : {...tab, parentId: parentId ?? null};
  });
}

async function undoClosedBranch() {
  const undo = (await browser.storage.local.get(BRANCH_UNDO_KEY))[BRANCH_UNDO_KEY];
  invariant(undo, "No closed branch to restore.");
  const windows = await openWindows();
  const live = windows.find(win => undo.contextId ? win.contextId === undo.contextId : win.id === undo.windowId);
  const items = await contexts();
  const context = undo.contextId ? contextById(items, undo.contextId) : null;
  const restoredEntireWindow = undo.tabs.length === undo.order.length && context?.savedAt === undo.savedAt;
  const current = live ? await windowTree(live.id) : restoredEntireWindow ? [] : context?.tabs ?? [];
  const merged = restoredTree(undo, current);
  const originals = new Map(current.map(tab => [tab.id, tab]));
  const added = merged.filter(tab => !originals.has(tab.id));
  const previousSelection = current.find(tab => tab.active);
  const selection = added.find(tab => tab.active) ?? previousSelection ?? merged.find(tab => tab.active) ?? merged[0];
  let windowId = live?.id;
  const created = [];
  const changed = [];
  try {
    if (live) {
      for (const [index, node] of merged.entries()) {
        const original = originals.get(node.id);
        if (!original) {
          const tab = await createContextTab(node, windowId, index);
          created.push(tab.id);
          if (selection.id === node.id) await browser.tabs.update(tab.id, {active: true});
        } else if (original.parentId !== node.parentId) {
          changed.push(original);
          await browser.sessions.setTabValue(node.tabId, TAB_KEY, tabMetadata(node));
        }
      }
    } else {
      const tabs = merged.map(node => ({...node, active: node.id === selection.id}));
      windowId = await openContext({...context, tabs}, windows, false);
    }
    await browser.windows.update(windowId, {focused: true});
    await browser.storage.local.remove(BRANCH_UNDO_KEY);
  } catch (error) {
    if (!live && windowId !== undefined) {
      await browser.windows.remove(windowId).catch(() => {});
    } else if (live) {
      for (const id of created.reverse()) await browser.tabs.remove(id).catch(() => {});
      for (const node of changed) {
        await browser.sessions.setTabValue(node.tabId, TAB_KEY, tabMetadata(node)).catch(() => {});
      }
      if (previousSelection) await browser.tabs.update(previousSelection.tabId, {active: true}).catch(() => {});
    }
    throw error;
  }
  return {windowId, restored: added.length};
}
