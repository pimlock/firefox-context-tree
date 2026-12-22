"use strict";

// Firefox's own tab groups. Firefox owns each open group: its tabs, name, color, and whether it is collapsed. Context
// Tree reads them from Firefox every time, so a change in the tab strip and one in the sidebar are the same change.
// It adds the group's note, stored by the group's ID, which Firefox keeps when the group changes windows, is saved and
// closed, or comes back with its window.
//
// A saved context stores its groups in `groups`, as groupRecord makes them, and each grouped tab has a `groupId`.
// Reopening creates new groups in Firefox, with new IDs.
//
// Firefox's rules: a group's tabs are next to each other, a group holds no pinned tabs and no other group.

const GROUP_NOTES_KEY = "tabGroupNotes.v1";
const GROUP_NOTE_LIMIT = 200;
const DISSOLVED_KEY = "dissolvedContexts.v1";
const GROUP_COLORS = new Set(["blue", "purple", "cyan", "orange", "yellow", "pink", "green", "grey", "red"]);

function groupRecord({id, title, color, collapsed}, note) {
  return {id, title: title ?? "", color, collapsed: collapsed === true, note: note ?? ""};
}

// The groups that have a tab in `tabs`, in the order of their first tab.
function groupsOf(tabs, groups = []) {
  const byId = new Map(groups.map(group => [group.id, group]));
  return [...new Set(tabs.map(tab => tab.groupId))].flatMap(id => (byId.has(id) ? [byId.get(id)] : []));
}

// The tabs without the group of those whose group is only partly among them: such tabs leave their group.
function wholeGroupsOnly(tabs, tree) {
  const size = (list, id) => list.filter(tab => tab.groupId === id).length;
  return tabs.map(tab => {
    if (!tab.groupId || size(tabs, tab.groupId) === size(tree, tab.groupId)) return tab;
    const {groupId: _, ...rest} = tab;
    return rest;
  });
}

// Moves an insertion index in `tabs` out of the middle of a group, or into `groupId`'s tabs when it is given.
function groupSlot(tabs, index, groupId) {
  if (groupId) {
    const first = tabs.findIndex(tab => tab.groupId === groupId);
    if (first < 0) return index;
    return Math.max(first, Math.min(index, tabs.findLastIndex(tab => tab.groupId === groupId) + 1));
  }
  const around = tabs[index]?.groupId;
  if (!around || tabs[index - 1]?.groupId !== around) return index;
  return tabs.findLastIndex(tab => tab.groupId === around) + 1;
}

async function groupNotes() {
  return new Map((await browser.storage.local.get(GROUP_NOTES_KEY))[GROUP_NOTES_KEY] ?? []);
}

// Keeps the notes of open groups and the most recent others, which groups that Firefox can reopen may still need.
async function saveGroupNote(id, note) {
  const notes = await groupNotes();
  notes.delete(id);
  if (note) notes.set(id, note);
  const open = new Set((await browser.tabGroups.query({})).map(group => group.id));
  const others = [...notes.keys()].filter(key => key !== id && !open.has(key));
  for (const key of others.slice(0, Math.max(0, others.length - GROUP_NOTE_LIMIT))) notes.delete(key);
  await browser.storage.local.set({[GROUP_NOTES_KEY]: [...notes]});
}

async function windowGroups(windowId) {
  const groups = await browser.tabGroups.query({windowId});
  if (!groups.length) return [];
  const [notes, tabs] = await Promise.all([groupNotes(), browser.tabs.query({windowId})]);
  return groupsOf(
    tabs,
    groups.map(group => groupRecord(group, notes.get(group.id))),
  );
}

async function openGroup(windowId, groupId) {
  const group = (await windowGroups(windowId)).find(item => item.id === groupId);
  invariant(group, "groupMissing");
  return group;
}

// Puts each member ({tabId, groupId}) in its group, or in none. A group that is not open in the window is created from
// its record in `groups`. Members of one group must already be next to each other, in order.
async function applyGroups(windowId, members, groups) {
  const current = new Map((await browser.tabs.query({windowId})).map(tab => [tab.id, tab.groupId]));
  const open = new Set((await browser.tabGroups.query({windowId})).map(group => group.id));
  const present = members.filter(member => current.has(member.tabId));
  const leaving = present.filter(member => !member.groupId && current.get(member.tabId) > 0);
  if (leaving.length) await browser.tabs.ungroup(leaving.map(member => member.tabId));
  for (const group of groupsOf(present, groups)) {
    const tabs = present.filter(member => member.groupId === group.id);
    if (open.has(group.id)) {
      const joining = tabs.filter(member => current.get(member.tabId) !== group.id);
      if (joining.length) await browser.tabs.group({groupId: group.id, tabIds: joining.map(member => member.tabId)});
      continue;
    }
    const id = await browser.tabs.group({createProperties: {windowId}, tabIds: tabs.map(member => member.tabId)});
    await browser.tabGroups.update(id, {title: group.title, color: group.color, collapsed: group.collapsed});
    if (group.note) await saveGroupNote(id, group.note);
  }
}

// Firefox saves a copy of every group that closes in its own list of groups, and reopening a context makes new groups,
// so each park would leave one more copy there. Context Tree has its own record of the groups it closes, so it
// ungroups their tabs first. Returns the records of the groups whose tabs are all closing.
async function dissolveGroups(windowId, closing) {
  const ids = new Set(closing.map(tab => tab.tabId));
  const tabs = (await browser.tabs.query({windowId})).filter(tab => tab.groupId > 0);
  if (!tabs.length) return [];
  const staying = new Set(tabs.filter(tab => !ids.has(tab.id)).map(tab => tab.groupId));
  const groups = (await windowGroups(windowId)).filter(group => !staying.has(group.id));
  const dissolved = new Set(groups.map(group => group.id));
  const leaving = tabs.filter(tab => dissolved.has(tab.groupId)).map(tab => tab.id);
  if (leaving.length) await browser.tabs.ungroup(leaving);
  return groups;
}

// Firefox's Reopen Closed Window brings a parked context's window back without the groups that parking dissolved.
async function rememberDissolved(contextId) {
  const stored = (await browser.storage.local.get(DISSOLVED_KEY))[DISSOLVED_KEY] ?? [];
  await browser.storage.local.set({[DISSOLVED_KEY]: [...stored.filter(id => id !== contextId), contextId]});
}

async function regroupReturnedContexts() {
  const stored = (await browser.storage.local.get(DISSOLVED_KEY))[DISSOLVED_KEY];
  if (!stored?.length) return;
  const items = await contexts();
  const waiting = new Set(stored.filter(id => items[id]?.groups?.length));
  for (const {id, contextId} of await openWindows()) {
    if (!waiting.has(contextId)) continue;
    const {tabs, groups} = items[contextId];
    const live = new Map((await windowTree(id)).map(node => [node.id, node]));
    const grouped = tabs.filter(node => node.groupId);
    // The tabs of a window that is coming back may not all be readable yet; its next tab event checks again.
    if (!grouped.every(node => live.has(node.id))) continue;
    if (!grouped.some(node => live.get(node.id).groupId)) {
      const members = grouped.map(node => ({tabId: live.get(node.id).tabId, groupId: node.groupId}));
      await applyGroups(id, members, groups);
    }
    waiting.delete(contextId);
  }
  if (waiting.size !== stored.length) await browser.storage.local.set({[DISSOLVED_KEY]: [...waiting]});
}

// Moves the tabs of a window from the `tree` order to the `desired` one, where some tabs may have a new group. Without
// groups it makes the fewest moves; with groups it moves only the `moving` tabs, because a tab that moves alone leaves
// its group.
async function reorderTabs(windowId, tree, desired, moving) {
  const byTabId = new Map(tree.map(tab => [tab.tabId, tab]));
  const from = tree.map(tab => tab.tabId);
  const to = desired.map(tab => tab.tabId);
  const grouped = desired.some(tab => tab.groupId) || tree.some(tab => tab.groupId);
  const groups = grouped ? await windowGroups(windowId) : [];
  const moves = grouped ? blockMoves(from, to, new Set(moving.map(tab => tab.tabId))) : nativeMoves(from, to);
  for (const move of moves) await moveNativeTab(byTabId.get(move.id), windowId, move.index);
  if (grouped) await applyGroups(windowId, desired, groups);
}

// Groups tabs with their branches, at the place of the first one. A tab inside a branch that stays behind moves after
// that branch, so that the group does not split it.
async function createGroup({windowId, tabIds, includeDescendants = true, title, color}) {
  const targets = await groupTargets(windowId, tabIds, includeDescendants);
  const used = new Set((await browser.tabGroups.query({windowId})).map(group => group.color));
  const unused = [...GROUP_COLORS].find(name => !used.has(name)) ?? "blue";
  const details = groupDetails({title, color: color ?? unused});
  const tree = await windowTree(windowId);
  const [first] = targets;
  const groupId = await browser.tabs.group({
    createProperties: {windowId},
    tabIds: targets.map(tab => tab.tabId),
  });
  await browser.tabGroups.update(groupId, details);
  if (!first.groupId && first.parentId) {
    const byId = new Map(tree.map(tab => [tab.id, tab]));
    let root = first;
    while (root.parentId) root = byId.get(root.parentId);
    const grouped = new Set(targets.map(tab => tab.id));
    if (!grouped.has(root.id)) {
      const rest = (await windowTree(windowId)).filter(tab => tab.groupId !== groupId);
      const end = groupSlot(rest, branchEnd(rest, root.id));
      await browser.tabGroups.move(groupId, {index: Math.max(end, rest.filter(tab => tab.pinned).length)});
    }
  }
  return {...(await openGroup(windowId, groupId)), added: targets.length};
}

// The tabs, and with includeDescendants their branches, in the order the sidebar shows them. Firefox unpins a pinned
// tab to group it, so choosing one is an error, and pinned tabs below the chosen ones are left out.
async function groupTargets(windowId, tabIds, includeDescendants) {
  const chosen = await liveTabTargets(windowId, tabIds);
  invariant(!chosen.some(tab => tab.pinned), "groupPinned");
  const tree = await windowTree(windowId);
  const ids = new Set(chosen.map(tab => tab.id));
  if (includeDescendants) for (const id of descendantIds(tree, ids)) ids.add(id);
  return treeOrder(tree).filter(tab => ids.has(tab.id) && !tab.pinned);
}

function groupDetails({title, color, collapsed}) {
  invariant(title === undefined || (typeof title === "string" && title.trim().length <= 200), "groupTitleLength");
  invariant(color === undefined || GROUP_COLORS.has(color), "groupColor");
  invariant(collapsed === undefined || typeof collapsed === "boolean", "foldedBoolean");
  return {
    ...(title !== undefined && {title: title.trim()}),
    ...(color !== undefined && {color}),
    ...(collapsed !== undefined && {collapsed}),
  };
}

async function addToGroup({windowId, groupId, tabIds, includeDescendants = true}) {
  await openGroup(windowId, groupId);
  const targets = await groupTargets(windowId, tabIds, includeDescendants);
  const joining = targets.filter(tab => tab.groupId !== groupId);
  if (joining.length) await browser.tabs.group({groupId, tabIds: joining.map(tab => tab.tabId)});
  return {added: joining.length};
}

async function removeFromGroup({windowId, tabIds, includeDescendants = true}) {
  const targets = (await groupTargets(windowId, tabIds, includeDescendants)).filter(tab => tab.groupId);
  if (targets.length) await browser.tabs.ungroup(targets.map(tab => tab.tabId));
  return {removed: targets.length};
}

async function updateGroup({windowId, groupId, title, color, collapsed}) {
  await openGroup(windowId, groupId);
  await browser.tabGroups.update(groupId, groupDetails({title, color, collapsed}));
  return openGroup(windowId, groupId);
}

async function groupTabIds(windowId, groupId) {
  await openGroup(windowId, groupId);
  return (await windowTree(windowId)).filter(tab => tab.groupId === groupId).map(tab => tab.id);
}

async function ungroup({windowId, groupId}) {
  return removeFromGroup({windowId, tabIds: await groupTabIds(windowId, groupId), includeDescendants: false});
}

async function closeGroup({windowId, groupId}) {
  return closeTabs({windowId, tabIds: await groupTabIds(windowId, groupId), undoable: true});
}

// Moves a whole group to another context or window, like tab.move, which takes the same destinations.
async function moveGroup({groupId, tabIds: _, includeDescendants: __, ...params}, follow) {
  return moveTabs({...params, tabIds: await groupTabIds(params.windowId, groupId)}, follow);
}

// Moves a whole group within its window, before or after a tab's branch or another group.
async function placeGroup({windowId, groupId, targetId, targetGroupId, position}) {
  invariant(["before", "after"].includes(position), "invalidPlacement");
  await openGroup(windowId, groupId);
  const tree = await windowTree(windowId);
  const rest = tree.filter(tab => tab.groupId !== groupId);
  const target = tree.find(tab => tab.id === targetId);
  const beside = targetGroupId ?? target?.groupId;
  if (beside === groupId) return {};
  const first = rest.findIndex(tab => (beside ? tab.groupId === beside : tab.id === targetId));
  invariant(first >= 0, "placementTabMissing");
  const after = beside
    ? rest.findLastIndex(tab => tab.groupId === beside) + 1
    : groupSlot(rest, branchEnd(rest, targetId));
  const pinned = rest.filter(tab => tab.pinned).length;
  await browser.tabGroups.move(groupId, {index: Math.max(position === "before" ? first : after, pinned)});
  return {};
}

// Places a tab with its branch at the top level before or after a group, or as the group's last tab.
async function placeTabAtGroup({windowId, tabId, targetGroupId, position}) {
  await openGroup(windowId, targetGroupId);
  const tree = await windowTree(windowId);
  const node = tree.find(tab => tab.id === tabId);
  invariant(node, "placementTabMissing");
  invariant(!node.pinned, "groupPinned");
  const below = descendantIds(tree, [node.id]);
  const block = tree.filter(tab => tab === node || (below.has(tab.id) && !tab.pinned));
  const rest = tree.filter(tab => !block.includes(tab));
  const edge =
    position === "before"
      ? tree.findIndex(tab => tab.groupId === targetGroupId)
      : tree.findLastIndex(tab => tab.groupId === targetGroupId) + 1;
  const at = tree.slice(0, edge).filter(tab => !block.includes(tab)).length;
  const groupId = position === "inside" ? targetGroupId : undefined;
  const desired = [...rest.slice(0, at), ...block.map(tab => ({...tab, groupId})), ...rest.slice(at)];
  await reorderTabs(windowId, tree, desired, block);
  if ((await withStoredParent(node, windowId)).parentId) await writeTabNode(node.tabId, {...node, parentId: null});
  return {};
}

async function groupNote({windowId, groupId, note}, writing) {
  const group = await openGroup(windowId, groupId);
  if (!writing) return {note: group.note};
  invariant(typeof note === "string" && note.length <= 10000, "noteLength");
  await saveGroupNote(groupId, note);
  return {note};
}
