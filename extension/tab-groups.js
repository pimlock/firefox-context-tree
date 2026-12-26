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
const CLOSED_GROUPS_KEY = "closedGroups.v1";
const CLOSED_GROUP_LIMIT = 200;
const CLOSED_GROUP_TAB_LIMIT = 500;
// Moving many tabs in one call takes a fraction of the time of one call each, but Firefox's window does nothing else
// meanwhile, so a large branch moves in parts.
const MOVED_AT_ONCE = 50;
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

// Runs a Firefox call for the tabs. Firefox refuses it when one of them has just closed, and then it is done for the others.
async function forOpenTabs(tabs, call) {
  for (let open = tabs; ; ) {
    try {
      return await call(open.map(tab => tab.tabId));
    } catch (error) {
      const closed = await Promise.all(open.map(tabClosed));
      if (!closed.includes(true) || !closed.includes(false)) throw error;
      open = open.filter((_, index) => !closed[index]);
    }
  }
}

// Puts each member ({tabId, groupId}) in its group, or in none. A group that is not open in the window is created from
// its record in `groups`. Members of one group must already be next to each other, in order. Returns the new ID of each
// created group by its recorded one.
async function applyGroups(windowId, members, groups) {
  const current = new Map((await browser.tabs.query({windowId})).map(tab => [tab.id, tab.groupId]));
  const open = new Set((await browser.tabGroups.query({windowId})).map(group => group.id));
  const present = members.filter(member => current.has(member.tabId));
  const created = new Map();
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
    created.set(group.id, id);
  }
  if (created.size) await renameRecordedGroups(created);
  return created;
}

// A group made from a record has a new ID. The other records of the group follow it, so that tabs that come back later
// join the group that is open now instead of making a second one.
async function renameRecordedGroups(ids) {
  const {[CLOSED_GROUPS_KEY]: closed, [BRANCH_UNDO_KEY]: undo} = await browser.storage.local.get([
    CLOSED_GROUPS_KEY,
    BRANCH_UNDO_KEY,
  ]);
  const known = ({id}) => ids.has(id);
  const renamed = group => (known(group) ? {...group, id: ids.get(group.id)} : group);
  if (closed?.some(({group}) => known(group))) {
    const items = closed.map(item => (known(item.group) ? {...item, group: renamed(item.group), open: true} : item));
    await browser.storage.local.set({[CLOSED_GROUPS_KEY]: items});
  }
  if (undo?.groups?.some(known)) {
    const tabs = undo.tabs.map(tab => (ids.has(tab.groupId) ? {...tab, groupId: ids.get(tab.groupId)} : tab));
    await browser.storage.local.set({[BRANCH_UNDO_KEY]: {...undo, groups: undo.groups.map(renamed), tabs}});
  }
}

// When a group's tabs all close together, Firefox moves them from its list of closed tabs, which Context Tree reads, to
// its own list of groups, which extensions cannot read, and each park would leave one more copy there. So Context Tree
// ungroups such tabs before it closes them, and rememberClosedGroups keeps the groups. Returns their records.
async function dissolveGroups(windowId, closing) {
  const ids = new Set(closing.map(tab => tab.tabId));
  const tabs = (await browser.tabs.query({windowId})).filter(tab => tab.groupId > 0);
  if (!tabs.length) return [];
  // Firefox still lists a tab that is closing already.
  const isStaying = ({id}) => !ids.has(id) && !removedTabIds.has(id);
  const staying = new Set(tabs.filter(isStaying).map(tab => tab.groupId));
  const groups = (await windowGroups(windowId)).filter(group => !staying.has(group.id));
  const dissolved = new Set(groups.map(group => group.id));
  const leaving = tabs.filter(tab => ids.has(tab.id) && dissolved.has(tab.groupId)).map(tab => tab.id);
  if (leaving.length) await browser.tabs.ungroup(leaving);
  for (const id of leaving) tabGroupIds.delete(id);
  for (const id of dissolved) closedGroupIds.add(id);
  return groups;
}

// The groups that closed tabs were in, one record per group: {group, tabIds, open}, with the tabs' own IDs. However a
// tab comes back, with Firefox's or Context Tree's commands, alone or with its window, it joins its group again. `open`
// says that the group is open without these tabs, so the tab joins it as it is now. `windowClosed` says that such a group
// closed with its window, and comes back with it.
async function closedGroups() {
  return (await browser.storage.local.get(CLOSED_GROUPS_KEY))[CLOSED_GROUPS_KEY] ?? [];
}

// Adds closed tabs to the records of their groups, whose details are the newest ones.
async function rememberClosedGroups(groups, tabs, open = false) {
  const added = groups
    .map(group => ({group, tabIds: tabs.filter(tab => tab.groupId === group.id).map(tab => tab.id), open}))
    .filter(({tabIds}) => tabIds.length);
  if (!added.length) return;
  const ids = new Set(added.flatMap(({tabIds}) => tabIds));
  const stored = (await closedGroups()).map(item => ({...item, tabIds: item.tabIds.filter(id => !ids.has(id))}));
  for (const item of added) {
    const earlier = stored.find(({group}) => group.id === item.group.id);
    if (earlier) item.tabIds = [...earlier.tabIds, ...item.tabIds].slice(-CLOSED_GROUP_TAB_LIMIT);
  }
  const replaced = new Set(added.map(({group}) => group.id));
  const others = stored.filter(({group, tabIds}) => tabIds.length && !replaced.has(group.id));
  await browser.storage.local.set({[CLOSED_GROUPS_KEY]: [...others, ...added].slice(-CLOSED_GROUP_LIMIT)});
}

// For tabs that are open again in the groups they belong in.
async function forgetClosedGroupTabs(ids) {
  const stored = await closedGroups();
  if (!stored.some(({tabIds}) => tabIds.some(id => ids.has(id)))) return;
  const left = stored.map(item => ({...item, tabIds: item.tabIds.filter(id => !ids.has(id))}));
  await browser.storage.local.set({[CLOSED_GROUPS_KEY]: left.filter(({tabIds}) => tabIds.length)});
}

async function regroupReopenedTabs() {
  const stored = await closedGroups();
  if (!stored.length) return;
  const tabs = (await browser.tabs.query({})).filter(tab => !tab.incognito && !removedTabIds.has(tab.id));
  const nodes = await readTabNodes(tabs);
  const reopened = new Map(tabs.map((tab, index) => [nodes[index]?.id, tab]));
  const windows = new Map((await browser.tabGroups.query({})).map(group => [group.id, group.windowId]));
  // Context Tree makes the record of a group it closes `open: false`, so an open one that is gone was ungrouped.
  // One whose window is closed can still come back.
  const valid = stored
    .filter(({group, open, windowClosed}) => !open || windowClosed || windows.has(group.id) || goneGroups.has(group.id))
    .map(({windowClosed, ...item}) => (windowClosed && !windows.has(item.group.id) ? {...item, windowClosed} : item));
  // Each tab is handled once, so one that the user ungroups later stays ungrouped.
  const left = valid
    .map(item => ({...item, tabIds: item.tabIds.filter(id => !reopened.has(id))}))
    .filter(({tabIds}) => tabIds.length);
  if (JSON.stringify(left) === JSON.stringify(stored)) return;
  await browser.storage.local.set({[CLOSED_GROUPS_KEY]: left});
  for (const {group, tabIds, open} of valid) {
    // Firefox puts a tab that it reopens between two tabs of another group in that group.
    const joining = tabIds
      .map(id => reopened.get(id))
      .filter(
        tab => tab && !tab.pinned && tab.groupId !== group.id && (!open || tab.windowId === windows.get(group.id)),
      );
    for (const [windowId, members] of Map.groupBy(joining, tab => tab.windowId)) {
      const grouped = members.map(tab => ({tabId: tab.id, groupId: group.id}));
      await applyGroups(windowId, grouped, [group]);
    }
  }
}

// Native tab ID -> its group, for tabs.onRemoved, which does not tell. A tab that changes windows leaves its group
// without a tabs.onUpdated event, while the tabs of a group that moves stay in it.
const tabGroupIds = new Map();
// Group ID -> its details, as Firefox reported them last. Without the closing animation, a group is gone when Firefox tells
// that its last tab closed.
const knownGroups = new Map();

function noteGroup(group) {
  knownGroups.delete(group.id);
  knownGroups.set(group.id, group);
  if (knownGroups.size > CLOSED_GROUP_LIMIT) knownGroups.delete(knownGroups.keys().next().value);
}

browser.tabGroups.onCreated.addListener(noteGroup);
browser.tabGroups.onUpdated.addListener(noteGroup);
void browser.tabGroups
  .query({})
  .then(groups => {
    for (const group of groups) if (!knownGroups.has(group.id)) noteGroup(group);
  })
  .catch(() => {});

// IDs of the groups that are gone because their last tab closed. The user ungrouped the others.
const closedGroupIds = new Set();

function noteTabGroup({id, groupId}) {
  if (groupId > 0) {
    tabGroupIds.set(id, groupId);
    closedGroupIds.delete(groupId);
  } else tabGroupIds.delete(id);
}

// IDs of the groups that closed with their windows, until their records say so.
const goneGroups = new Set();

function noteGroupWindowClosed(groupId) {
  if (goneGroups.has(groupId)) return;
  goneGroups.add(groupId);
  void serialize(async () => {
    const stored = await closedGroups();
    const isGone = ({group, open}) => open && group.id === groupId;
    if (!stored.some(isGone)) return;
    const items = stored.map(item => (isGone(item) ? {...item, windowClosed: true} : item));
    await browser.storage.local.set({[CLOSED_GROUPS_KEY]: items});
  })
    .catch(() => {})
    .finally(() => goneGroups.delete(groupId));
}

// A tab that closes while its group stays open is remembered too: Firefox would put it back, but not once Context Tree
// has closed or parked the rest and made the group again, with another ID.
function rememberClosedTab(tabId, id, isWindowClosing) {
  const groupId = tabGroupIds.get(tabId);
  tabGroupIds.delete(tabId);
  if (groupId && isWindowClosing) return noteGroupWindowClosed(groupId);
  if (!groupId || !id) return;
  // Both are asked now: a long command can hold the queue up until the group is gone, or has been ungrouped.
  if (![...tabGroupIds.values()].includes(groupId)) closedGroupIds.add(groupId);
  const asked = browser.tabGroups.get(groupId).catch(() => null);
  void serialize(async () => {
    const note = (await groupNotes()).get(groupId);
    const group = (await asked) ?? knownGroups.get(groupId);
    const earlier = (await closedGroups()).find(item => item.group.id === groupId)?.group;
    const details = group ? groupRecord(group, note) : earlier && {...earlier, note: note ?? ""};
    if (details) await rememberClosedGroups([details], [{id, groupId}], !closedGroupIds.has(groupId));
  }).catch(() => {});
}

// Tabs that closed while their branch moved go to their place in the `desired` order when they reopen, in its group or in
// none. This waits for the records that their closing makes.
function moveClosed(windowId, tabs, desired, groups) {
  void serialize(async () => {
    for (const tab of tabs) {
      moveClosedPlace(windowId, tab.id, desired[desired.indexOf(tab) - 1], Boolean(tab.groupId));
    }
    await forgetClosedGroupTabs(new Set(tabs.map(tab => tab.id)));
    for (const {id: groupId} of groupsOf(tabs, groups)) {
      const [group] = (await windowGroups(windowId)).filter(item => item.id === groupId);
      if (group) await rememberClosedGroups([group], tabs, true);
    }
  }).catch(() => {});
}

// Those of the `tabs`, which were grouped together, that closed right before join the group when they reopen.
async function groupClosed(windowId, tabs, groupId) {
  const grouped = tabs.map(tab => ({...tab, groupId}));
  const closed = grouped.filter(tab => removedTabIds.has(tab.tabId));
  if (closed.length) moveClosed(windowId, closed, grouped, await windowGroups(windowId));
}

// Moves the tabs of a window from the `tree` order to the `desired` one, as moveInOrder does. When a tab closes or goes to
// another window meanwhile, the others go on to their places.
async function reorderTabs(windowId, tree, desired, moving) {
  const ids = new Set(moving.map(tab => tab.id));
  const groups = [];
  const isOpen = tab => !removedTabIds.has(tab.tabId);
  for (let now = tree, wanted = desired; ; ) {
    await closedTabsLeft(windowId);
    try {
      const moved = now.filter(tab => ids.has(tab.id));
      if (await moveInOrder(windowId, now, wanted, moved, groups)) {
        const closed = desired.filter(tab => ids.has(tab.id) && !isOpen(tab));
        if (closed.length) moveClosed(windowId, closed, desired, groups);
        return;
      }
    } catch (error) {
      // Firefox can refuse a closed tab before it reports the close.
      const closed = Number(/^Invalid tab ID: (\d+)/.exec(error?.message ?? "")?.[1]);
      if (wanted.some(tab => tab.tabId === closed)) removedTabIds.add(closed);
      if (wanted.every(isOpen)) throw error;
    }
    now = await windowTree(windowId);
    const open = new Map(now.map(tab => [tab.tabId, tab]));
    // A tab can also have left for another window.
    const left = wanted.filter(tab => open.has(tab.tabId));
    // Or it was away and is back, as Firefox lists it here.
    const isBack = left.filter(tab => newWindowIds.delete(tab.tabId)).length > 0;
    invariant(isBack || left.length < wanted.length, "moveFailed", wanted[0].title);
    wanted = left.map(({tabId, groupId}) => ({...open.get(tabId), groupId}));
    // One that opened meanwhile stays behind the tab before it.
    now.forEach((tab, index) => {
      if (wanted.some(item => item.tabId === tab.tabId)) return;
      const before = wanted.findIndex(item => item.tabId === now[index - 1]?.tabId);
      wanted.splice(groupSlot(wanted, before + 1, tab.groupId), 0, tab);
    });
  }
}

// Moves the tabs of a window from the `tree` order to the `desired` one, where some tabs may have a new group. Without
// groups it moves the fewest tabs; with groups it moves only the `moving` tabs, because a tab that moves alone leaves
// its group. Firefox removes a group when its last tab leaves, so a group that keeps its tabs moves as one. The two tabs
// of a split view move as one, and stay next to each other whatever `desired` says. Returns false, before it has moved
// them all, when one of the tabs has closed or left the window, as the indexes are then wrong. `known` keeps the groups
// there were at first.
async function moveInOrder(windowId, tree, desired, moving, known) {
  const wanted = joinSplits(desired);
  const units = new Map(splitUnits(wanted).map(unit => [unit[0].tabId, unit]));
  // Each unit goes by the native ID of its first tab.
  const unitOf = new Map([...units].flatMap(([key, unit]) => unit.map(tab => [tab.tabId, key])));
  const sizes = new Map([...units].map(([key, unit]) => [key, unit.length]));
  const from = splitUnits(tree).map(unit => unitOf.get(unit[0].tabId));
  const to = [...units.keys()];
  const grouped = wanted.some(tab => tab.groupId) || tree.some(tab => tab.groupId);
  if (grouped) known.push(...(await windowGroups(windowId)).filter(({id}) => !known.some(group => group.id === id)));
  const ids = new Set(moving.map(tab => unitOf.get(tab.tabId)));
  const groupAfter = new Map(wanted.map(tab => [tab.tabId, tab.groupId]));
  const parted = new Set(
    tree
      .filter(tab => !ids.has(unitOf.get(tab.tabId)) || groupAfter.get(tab.tabId) !== tab.groupId)
      .map(tab => tab.groupId),
  );
  const whole = new Map(
    tree.filter(tab => tab.groupId && !parted.has(tab.groupId)).map(tab => [unitOf.get(tab.tabId), tab.groupId]),
  );
  const wholeIds = new Set(whole.values());
  // A split view whose two tabs change places.
  for (const [index, {tabId}] of tree.entries()) {
    const unit = units.get(unitOf.get(tabId));
    if (unit.length > 1 && unit[1].tabId === tabId && tree[index + 1]?.tabId === unit[0].tabId) {
      await moveNativeTabs(unit, windowId, index);
    }
  }
  const moves = blockMoves(from, to, grouped ? ids : new Set(nativeMoves(from, to).map(({id}) => id)), whole);
  // Firefox can end a split view that moves in one call with other tabs. It can also add a tab to the group it lands
  // beside. If that group moves later, the tab must not go with it, so it leaves before the next one moves.
  const isAlone = id => wholeIds.size > 0 || sizes.get(id) > 1;
  const isOneGone = () => tree.some(tab => hasLeftWindow(tab, windowId));
  for (const {ids: keys, groupId, index} of joinedMoves(tabMoves(moves, from, sizes, whole), MOVED_AT_ONCE, isAlone)) {
    if (isOneGone()) return false;
    if (groupId) {
      await browser.tabGroups.move(groupId, {index});
      continue;
    }
    const [id] = keys;
    const tabs = keys.flatMap(key => units.get(key));
    const moved = await moveNativeTabs(tabs, windowId, index);
    if (moved.groupId > 0 && moved.groupId !== groupAfter.get(id) && wholeIds.has(moved.groupId)) {
      await browser.tabs.ungroup(tabs.map(tab => tab.tabId));
    }
  }
  if (isOneGone()) return false;
  if (grouped) await applyGroups(windowId, wanted, known);
  return true;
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
  const groupId = await forOpenTabs(targets, ids => browser.tabs.group({createProperties: {windowId}, tabIds: ids}));
  await browser.tabGroups.update(groupId, details);
  await groupClosed(windowId, targets, groupId);
  if (!first.groupId && first.parentId) {
    const byId = new Map(tree.map(tab => [tab.id, tab]));
    let root = first;
    while (root.parentId) root = byId.get(root.parentId);
    const grouped = new Set(targets.map(tab => tab.id));
    if (!grouped.has(root.id)) {
      await closedTabsLeft(windowId);
      const rest = (await windowTree(windowId)).filter(tab => tab.groupId !== groupId);
      // The tab at the top can have closed meanwhile.
      if (rest.some(tab => tab.id === root.id)) {
        const end = groupSlot(rest, placementIndex(rest, root.id, "after"));
        await browser.tabGroups.move(groupId, {index: Math.max(end, rest.filter(tab => tab.pinned).length)});
      }
    }
  }
  await gatherBranches(windowId, new Set(targets.map(tab => tab.id)));
  return {...(await openGroup(windowId, groupId)), added: targets.length};
}

// The tabs, and with includeDescendants their branches, in the order the sidebar shows them. The other tab of a split
// view comes along, as Firefox groups both. Firefox unpins a pinned tab to group it, so choosing one is an error, and
// pinned tabs below the chosen ones are left out.
async function groupTargets(windowId, tabIds, includeDescendants) {
  const chosen = await liveTabTargets(windowId, tabIds);
  invariant(!chosen.some(tab => tab.pinned), "groupPinned");
  const tree = await windowTree(windowId);
  const ids = withSplits(
    tree,
    chosen.map(tab => tab.id),
    includeDescendants,
  );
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

// Adds tabs with their branches at a group's top level: a chosen tab whose parent is already there does not go under it.
async function addToGroup({windowId, groupId, tabIds, includeDescendants = true}) {
  await openGroup(windowId, groupId);
  const targets = await groupTargets(windowId, tabIds, includeDescendants);
  const joining = targets.filter(tab => tab.groupId !== groupId);
  if (!joining.length) return {added: 0};
  const before = await windowTree(windowId);
  await forOpenTabs(joining, ids => browser.tabs.group({groupId, tabIds: ids}));
  await groupClosed(windowId, joining, groupId);
  const added = new Set(joining.map(tab => tab.id));
  const tree = await windowTree(windowId);
  for (const tab of tree.filter(item => added.has(item.id) && item.parentId && !added.has(item.parentId))) {
    await writeOpenTabNode({...tab, parentId: null});
  }
  await keepShownParents(windowId, before, added);
  // The added tabs can come from different places, and can find their children in the group.
  await gatherBranches(windowId, added);
  return {added: joining.length};
}

async function removeFromGroup({windowId, tabIds, includeDescendants = true}) {
  // Pinned tabs are in no group, so a selection may hold them.
  const chosen = (await liveTabTargets(windowId, tabIds)).filter(tab => !tab.pinned).map(tab => tab.id);
  if (!chosen.length) return {removed: 0};
  const targets = (await groupTargets(windowId, chosen, includeDescendants)).filter(tab => tab.groupId);
  if (!targets.length) return {removed: 0};
  await forOpenTabs(targets, ids => browser.tabs.ungroup(ids));
  // A tab whose parent is outside the group goes back under it.
  await gatherBranches(windowId, new Set(targets.map(tab => tab.id)));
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

async function closeGroup({windowId, groupId, record}) {
  return closeTabs({windowId, tabIds: await groupTabIds(windowId, groupId), undoable: true, record});
}

// Moves a whole group to another context or window, like tab.move, which takes the same destinations. In a window it can go
// to a place that groupPlace finds.
async function moveGroup({groupId, tabIds: _, includeDescendants: __, ...params}, follow) {
  return moveTabs({...params, tabIds: await groupTabIds(params.windowId, groupId), wholeGroup: true}, follow);
}

// The index of a group's place among the `tabs` of a window: before or after a tab's branch or another group, behind the
// pinned tabs.
function groupPlace(tabs, {targetId, targetGroupId, position}) {
  invariant(["before", "after"].includes(position), "invalidPlacement");
  const beside = targetGroupId ?? tabs.find(tab => tab.id === targetId)?.groupId;
  const isBeside = tab => (beside ? tab.groupId === beside : tab.id === targetId);
  invariant(tabs.some(isBeside), "placementTabMissing");
  let index;
  if (!beside) index = groupSlot(tabs, placementIndex(tabs, targetId, position));
  else index = position === "before" ? tabs.findIndex(isBeside) : tabs.findLastIndex(isBeside) + 1;
  return Math.max(index, tabs.filter(tab => tab.pinned).length);
}

// Moves a whole group within its window, before or after a tab's branch or another group.
async function placeGroup({windowId, groupId, targetId, targetGroupId, position}) {
  invariant(["before", "after"].includes(position), "invalidPlacement");
  await openGroup(windowId, groupId);
  await closedTabsLeft(windowId);
  const tree = await windowTree(windowId);
  if ((targetGroupId ?? tree.find(tab => tab.id === targetId)?.groupId) === groupId) return {};
  const rest = tree.filter(tab => tab.groupId !== groupId);
  await browser.tabGroups.move(groupId, {index: groupPlace(rest, {targetId, targetGroupId, position})});
  return {};
}

// Places a tab with its branch at the top level before or after a group, or as the group's last tab.
async function placeTabAtGroup({windowId, tabId, targetGroupId, position}) {
  await openGroup(windowId, targetGroupId);
  const tree = await windowTree(windowId);
  const node = tree.find(tab => tab.id === tabId);
  invariant(node, "placementTabMissing");
  invariant(!node.pinned, "groupPinned");
  const ids = withSplits(tree, [node.id]);
  const block = tree.filter(tab => ids.has(tab.id) && !tab.pinned);
  const rest = tree.filter(tab => !block.includes(tab));
  const edge =
    position === "before"
      ? tree.findIndex(tab => tab.groupId === targetGroupId)
      : tree.findLastIndex(tab => tab.groupId === targetGroupId) + 1;
  const at = tree.slice(0, edge).filter(tab => !block.includes(tab)).length;
  const groupId = position === "inside" ? targetGroupId : undefined;
  const desired = [...rest.slice(0, at), ...block.map(tab => ({...tab, groupId})), ...rest.slice(at)];
  await reorderTabs(windowId, tree, desired, block);
  const reparented = (await withStoredParent(node, windowId)).parentId;
  if (reparented) await writeMovedParent(windowId, node, null);
  const placed = await placeSplitPartner(windowId, tree, node, null);
  if (reparented || node.groupId !== groupId) await keepShownParents(windowId, tree, placed);
  if (node.groupId !== groupId || tree.some(tab => tab.pinned)) await gatherMoved(windowId, node, placed);
  return {};
}

async function groupNote({windowId, groupId, note}, writing) {
  const group = await openGroup(windowId, groupId);
  if (!writing) return {note: group.note};
  invariant(typeof note === "string" && note.length <= 10000, "noteLength");
  await saveGroupNote(groupId, note);
  noteWindowChange(windowId);
  return {note};
}
