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

// Saves an open context and closes its window first. If the window stays open, the context is not archived. `note`
// replaces the context's note, and stays also when the window does.
async function archiveContext({contextId, note, drops}) {
  const known = contextById(await contexts(), contextId);
  const open = (await openWindows()).find(win => win.contextId === contextId);
  if (open) await checkParkingDrops(open.id, known, drops);
  if (note !== undefined) await contextNote({contextId, note}, true);
  const items = await contexts();
  const window = (await openWindows()).find(win => win.contextId === contextId);
  if (window) await park(items[contextId], window, items, drops);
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
