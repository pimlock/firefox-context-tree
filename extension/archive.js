"use strict";

// Archived contexts: put away for later, out of the palette, Move to… and every client's reach. They have a storage key
// of their own, so whatever works with contexts() leaves them out. Only the Archive page (archive.html) reads them.

const ARCHIVE_KEY = "archivedContexts.v1";

async function archivedContexts() {
  return withSettledTrees((await browser.storage.local.get(ARCHIVE_KEY))[ARCHIVE_KEY] ?? {});
}

function archivedById(items, id) {
  invariant(Object.hasOwn(items, id), "archivedContextNotFound");
  return items[id];
}

// The window that a context is archived as, and the others that show it: its current one, whichever window asks. If none
// is surely the current one, the one that asks (`windowId`) counts.
async function archivedWindows(context, windowId) {
  const windows = (await openWindows()).filter(win => win.contextId === context.id);
  let main = windows.find(win => win.id === windowId) ?? windows[0];
  if (windows.length > 1 && context.tabs.length) {
    for (const win of windows) if (await isCurrentWindow(win.id, context)) main = win;
  }
  return {main, others: windows.filter(win => win !== main)};
}

async function checkArchiveDrops(contextId, windowId, drops) {
  const context = contextById(await contexts(), contextId);
  const {main} = await archivedWindows(context, windowId);
  if (main) await checkParkingDrops(main.id, context, drops);
}

// Saves what all windows of the context show, together, and then closes them: the main one last.
async function closeArchivedWindows(contextId, {main, others}, drops) {
  const windows = [main, ...others];
  for (const {id} of windows) await waitForAddresses(id);
  // The context gets what the other windows have, also from the last moment.
  await saveOpenContexts(windows.map(win => win.id));
  const items = await contexts();
  const context = contextById(items, contextId);
  await checkParkingDrops(main.id, context, drops);
  const {snapshot, browserTabs} = await capture(context, main.id);
  const saved = new Set(snapshot.tabs.map(node => node.id));
  const closing = [];
  for (const {id} of others) {
    const tree = await windowTree(id);
    invariant(!tree.some(node => !saved.has(node.id) && !isEmptyTab(node)), "tabsChangedWhileSaving");
    closing.push([id, tree]);
  }
  await save(items, snapshot);
  closing.push([main.id, browserTabs]);
  const spare = await openSpareWindow(windows.length);
  for (const [id, tree] of closing) {
    try {
      await closeCapturedWindow(id, tree, context, {isArchive: true});
    } catch (error) {
      // A page's question can keep the window open. It comes to the front, so that the user sees the question.
      if (error.code === "windowNotArchived") await browser.windows.update(id, {focused: true}).catch(() => {});
      else if (spare) await browser.windows.remove(spare.id).catch(() => {});
      throw error;
    }
  }
}

// Saves an open context and closes its windows first. If one stays open, the context is not archived. `note` replaces the
// context's note, and stays also when a window does.
async function archiveContext({contextId, windowId, note, drops}) {
  await checkArchiveDrops(contextId, windowId, drops);
  if (note !== undefined) await contextNote({contextId, note}, true);
  const windows = await archivedWindows(contextById(await contexts(), contextId), windowId);
  if (windows.main) await closeArchivedWindows(contextId, windows, drops);
  const [{[contextId]: context, ...rest}, archived, usage] = await Promise.all([
    contexts(),
    archivedContexts(),
    usageFor(CONTEXT_USAGE_KEY),
  ]);
  delete usage[contextId];
  // One write, so that the context is never in both places or in neither.
  await browser.storage.local.set({
    [DATA_KEY]: rest,
    [ARCHIVE_KEY]: {...archived, [contextId]: {...context, archivedAt: Date.now()}},
    [CONTEXT_USAGE_KEY]: usage,
  });
  return {id: contextId, name: context.name, tabs: context.tabs.length};
}

async function listArchive() {
  return Object.values(await archivedContexts())
    .sort((a, b) => b.archivedAt - a.archivedAt)
    .map(({id, name, note, archivedAt, tabs}) => ({
      id,
      name,
      note: note ?? "",
      archivedAt,
      tabs: tabs.map(tab => ({
        id: tab.id,
        parentId: tab.parentId ?? null,
        title: tab.label || tab.title || tab.url,
        url: tab.url,
        note: tab.note ?? "",
      })),
    }));
}

// The name, or "Name (2)" and so on when a context took it since.
function freeName(items, name) {
  const taken = new Set(Object.values(items).map(item => item.name.toLowerCase()));
  let free = name;
  for (let number = 2; taken.has(free.toLowerCase()); number++) {
    const suffix = ` (${number})`;
    free = name.slice(0, 80 - suffix.length) + suffix;
  }
  return free;
}

// Makes the context a parked one again, and opens it if asked.
async function restoreArchived({contextId, open}) {
  const [items, archived] = await Promise.all([contexts(), archivedContexts()]);
  const {archivedAt: _, ...context} = archivedById(archived, contextId);
  // Firefox can have reopened the window that had this context. It must not take the archived tabs' place.
  for (const win of await browser.windows.getAll({windowTypes: ["normal"]})) {
    if ((await browser.sessions.getWindowValue(win.id, WINDOW_KEY)) === contextId) {
      await browser.sessions.setWindowValue(win.id, WINDOW_KEY, "");
    }
  }
  const restored = {...context, name: freeName(items, context.name)};
  delete archived[contextId];
  await browser.storage.local.set({[DATA_KEY]: {...items, [contextId]: restored}, [ARCHIVE_KEY]: archived});
  await rememberContextUse(contextId, Date.now());
  if (open === true) await reopenContext(restored, await openWindows());
  return {id: contextId, name: restored.name};
}

async function deleteArchived({contextId}) {
  const archived = await archivedContexts();
  archivedById(archived, contextId);
  delete archived[contextId];
  await browser.storage.local.set({[ARCHIVE_KEY]: archived});
  return {id: contextId};
}

// Opens one archived tab's page in a new tab. The archive keeps the tab.
async function openArchivedTab({contextId, tabId, windowId}) {
  const context = archivedById(await archivedContexts(), contextId);
  const node = context.tabs.find(tab => tab.id === tabId);
  invariant(node, "tabMissing");
  await createInContainer({
    windowId,
    active: true,
    ...(node.url !== "about:newtab" && {url: openableUrl(node)}),
    ...(node.cookieStoreId && {cookieStoreId: node.cookieStoreId}),
  });
  return {};
}
