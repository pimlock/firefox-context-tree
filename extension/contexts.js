"use strict";

// Command palette: one search over contexts, tabs, and commands, with scopes, a preview pane,
// and a → view of everything you can do with a context or tab.

const $ = id => document.getElementById(id);
const search = $("search");
const results = $("results");
const preview = $("preview");
const status = $("status");
const IS_MAC = typeof navigator !== "undefined" && /Mac/.test(navigator.platform ?? "");
const MOD_ENTER = IS_MAC ? "Meta+Enter" : "Control+Enter";
const CLOSE_KEY = pageKey("closeResult", IS_MAC);
const ACTION_KEYS = new Set(paletteActionKeys(IS_MAC));

const SCOPES = {
  all: {prefix: "", placeholder: t("paletteSearchAll")},
  contexts: {prefix: "@", placeholder: t("paletteSearchContexts")},
  commands: {prefix: ">", placeholder: t("paletteSearchCommands")},
  tabs: {prefix: "#", placeholder: t("paletteSearchTabs")},
};
const SCOPE_ORDER = ["all", "contexts", "commands", "tabs"];
const SCOPE_LABELS = {
  all: t("paletteScopeAll"),
  contexts: t("contextsTitle"),
  tabs: t("paletteScopeTabs"),
  commands: t("paletteCommands"),
};
// Palette commands whose shortcut has another name in manifest.json, because Firefox runs it itself.
const BUILT_IN_SHORTCUTS = {"toggle-sidebar": "_execute_sidebar_action"};

let windowId;
let scope = "contexts";
let step = null;
let contexts = [];
let contextsLoaded = false;
// Until then, typing only fills the field and nothing can be chosen.
let loaded = false;
// When the highlighted row was drawn, if it changed without a key press.
let drawnAt = 0;
let tabs = [];
// Firefox's tab groups in this window.
let groups = [];
let tabsLoad;
let sidebar;
let selection = [];
let commandUsage = {};
let matches = [];
let groupTotals = {};
let active = -1;
// Whether the user moved the highlight in these results. It then stays on its result when more arrive.
let moved = false;
let busy = false;
let viewRevision = 0;
let includeBookmarks = false;
let showTabAge = true;
let alwaysShowNotes = false;
let foldButton = "icon";
let clickFolds = true;
let askBeforeParking = true;
let tabDividers = false;
let density = "default";
let followMoves = false;
let newTabPosition = "root";
let gettingStartedShown = false;
// Whether paired tools get nothing because Firefox's data permission is missing.
let dataBlocked = false;
let branchUndoAvailable = false;
let bookmarkEntries = [];
let bookmarkLoad;
let bookmarkBusy = false;
const tabSourceKeys = {saved: "searchIncludeSavedContexts.v1", closed: "searchIncludeRecentlyClosed.v1"};
const PREVIEW_HEIGHT_KEY = "palettePreviewHeight.v1";
const BRANCH_UNDO_KEY = "branchUndo.v1";
const FIRST_RUN_KEY = "firstRun.v1";
const PREVIEW_MIN_HEIGHT = 64;
const PREVIEW_MAX_HEIGHT = 360;
const tabSources = {saved: false, closed: false};
let previewHeight = null;
let closedEntries = [];
let closedRevision = 0;
let searchShortcuts = SearchShortcuts.defaults(IS_MAC);
let commandKeys = {};
let lastValue = "";

// ---------- Icons ----------
const ICONS = {
  window: "M4 6h16v12H4zM4 10h16",
  tab: "M6 4h8l4 4v12H6zM14 4v4h4",
  unloaded: "M19 14.5A8 8 0 0 1 9.5 5a8 8 0 1 0 9.5 9.5Z",
  saved: "M4 8h16V5H4zM6 8v11h12V8M10 12h4",
  bookmark: "M7 4h10v16l-5-4-5 4z",
  undo: "M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3",
  move: "M5 12h14m-5-5 5 5-5 5",
  copy: "M9 9h11v11H9zM15 9V4H4v11h5",
  close: "M6 6l12 12M18 6 6 18",
  park: "M3 8h18V4H3Zm2 0v12h14V8m-9 4h4",
  pin: "M12 17v5M8 3h8l-1 6 3 4H6l3-4z",
  duplicate: "M4 4h11v11H4zM9 9h11v11H9z",
  reload: "M19 12a7 7 0 1 1-2-5l3 3M20 4v6h-6",
  mute: "M4 9h4l5-4v14l-5-4H4zM17 9l5 6M22 9l-5 6",
  note: "M5 4h14v12l-4 4H5zM15 20v-4h4M9 9h6M9 13h4",
  open: "M13 5h6v6M19 5l-9 9M10 6H5v13h13v-5",
  pen: "M4 20h4L19 9l-4-4L4 16v4Zm9-13 4 4",
  sidebar: "M4 5h16v14H4zM10 5v14",
  select: "m4 6 2 2 3-3M4 13l2 2 3-3M4 20l2 2 3-3M13 6h8M13 13h8M13 20h8",
  gear: "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1",
  plus: "M12 5v14M5 12h14",
  group: "M4 5h16v14H4zM4 10h16M8 14.5h8",
  ungroup: "M4 9V5h4M16 5h4v4M20 15v4h-4M8 19H4v-4",
  child: "M6 5v9h12M14 10l4 4-4 4",
  "no-container":
    "M12 4a8 8 0 0 1 3 .6M18.500 7.500a8 8 0 0 1 1.500 4.500M19 16a8 8 0 0 1-3 3M12 20a8 8 0 0 1-3.500-.800M5.500 16.500A8 8 0 0 1 4 12M5 8a8 8 0 0 1 3-3",
  container: "M12 4l8 4-8 4-8-4zM4 12l8 4 8-4M4 16l8 4 8-4",
  search: "M10.5 5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11ZM15 15l4 4",
  archive: "M4 5h16v4H4zM5 9v10h14V9M12 11v5M9.5 14l2.5 2.5 2.5-2.5",
  log: "M5 4h14v16H5zM9 9h6M9 13h6M9 17h3",
  chart: "M5 20V11M11 20V5M17 20v-6M3 20h18",
  check: "M5 12l5 5 9-10",
  none: "",
  replace: "M4 8h13l-3-3M20 16H7l3 3",
  plug: "M9 3v5M15 3v5M7 8h10v4a5 5 0 0 1-10 0zM12 17v4",
};

function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICONS[name] ?? ICONS.tab);
  svg.append(path);
  return svg;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// ---------- Helpers ----------
async function call(method, params = {}) {
  const reply = await browser.runtime.sendMessage({v: 1, method, params: {windowId, ...params}});
  if (!reply.ok) throw Object.assign(new Error(replyError(reply)), {code: reply.code});
  return reply.result;
}

const relativeTime = new Intl.RelativeTimeFormat(uiLanguage, {numeric: "auto"});
function ago(time) {
  if (!(time > 0) || isAhead(time)) return "";
  const minutes = (Date.now() - time) / 60000;
  if (minutes < 1) return t("paletteJustNow");
  const [value, unit] =
    minutes < 60 ? [minutes, "minute"] : minutes < 1440 ? [minutes / 60, "hour"] : [minutes / 1440, "day"];
  return relativeTime.format(-Math.round(value), unit);
}

function countLabel(count) {
  return tp("paletteTabCount", count);
}

function currentContext() {
  return contexts.find(context => context.windowId === windowId);
}

function canReplace() {
  return !!currentContext();
}

function showsTabSources() {
  return loaded && !step && (scope === "all" || scope === "tabs");
}

function terms() {
  return SearchMatch.terms(search.value);
}

function contextTabs(context) {
  return tabs.filter(tab => tab.contextId === context.id);
}

function treeSiblings(tab) {
  return tabs.filter(other => other.windowId === tab.windowId && other.contextId === tab.contextId);
}

function childrenOf(tab, list = treeSiblings(tab)) {
  return list.filter(other => other.parentId === tab.tabId);
}

function descendantsOf(tab) {
  const list = treeSiblings(tab);
  const found = new Set();
  const visit = parent => {
    for (const child of childrenOf(parent, list)) {
      if (found.has(child)) continue;
      found.add(child);
      visit(child);
    }
  };
  visit(tab);
  return found;
}

// The sidebar selection in this window, or the active tab when nothing is selected.
async function actionTabs() {
  if (selection.length) return selection;
  const tab = (await call("palette.tabs")).find(item => item.active);
  if (!tab) throw new Error(t("paletteNoActiveTab"));
  return [{id: tab.tabId, title: tab.title, url: tab.url}];
}

// The one tab that Rename tab… and the note command are for.
async function targetTab() {
  const [{id}] = await actionTabs();
  const tab = (await call("palette.tabs")).find(item => item.tabId === id);
  if (!tab) throw new Error(t("error_selectedTabMissing"));
  return {...tab, windowId};
}

function previewTargets() {
  if (selection.length) return selection;
  const tab = tabs.find(item => item.windowId === windowId && item.active);
  return tab ? [{id: tab.tabId, title: tab.title, url: tab.url}] : [];
}

// Whether every tab a command applies to has `field` set (true), none has (false), or the tabs differ or are not
// loaded yet (null).
function targetsShare(field) {
  const ids = selection.length
    ? selection.map(tab => tab.id)
    : [tabs.find(tab => tab.windowId === windowId && tab.active)?.tabId];
  const known = ids.map(id => tabs.find(tab => tab.windowId === windowId && tab.tabId === id));
  if (!known.length || known.some(tab => !tab)) return null;
  if (known.every(tab => tab[field] === true)) return true;
  return known.every(tab => tab[field] !== true) ? false : null;
}

// The group that holds every tab the commands apply to, if there is one.
function targetGroup() {
  const ids = new Set(previewTargets().map(tab => tab.id));
  const found = new Set(tabs.filter(tab => tab.windowId === windowId && ids.has(tab.tabId)).map(tab => tab.groupId));
  return found.size === 1 ? groups.find(group => found.has(group.id)) : undefined;
}

function windowTabsOf(group) {
  return tabs.filter(tab => tab.windowId === windowId && tab.groupId === group.id);
}

// Picks the wording for the current tab, one selected tab, or several selected tabs.
function byTarget(current, one, many) {
  return selection.length ? (selection.length === 1 ? one : many) : current;
}

async function finish(callback) {
  if (busy) return;
  busy = true;
  status.textContent = "";
  try {
    await callback();
    window.close();
  } catch (error) {
    status.textContent = error.message;
  } finally {
    busy = false;
  }
}

function openApprovals() {
  return finish(async () => {
    const result = await browser.runtime.sendMessage({approvalScreen: "open"});
    if (!result.ok) throw new Error(replyError(result));
  });
}

const APPROVALS_TARGET = {id: "approvals", closes: null};

// With large text the line moves the results, and it can always come up under the mouse.
function showApprovals(count) {
  const line = $("approvals");
  if (line.hidden !== !count) holdMouse();
  line.hidden = !count;
  line.textContent = count ? tp("approvalsWaiting", count) : "";
}

function action(label, iconName, detail, run, extra = {}) {
  return {
    kind: "action",
    label,
    detail,
    icon: iconName,
    run,
    primaryLabel: label,
    danger: extra.danger === true,
    shortcut: extra.shortcut ?? "",
    ...(extra.container && {container: extra.container}),
    haystack: `${label} ${detail}`.toLowerCase(),
  };
}

// ---------- Contexts ----------
function openContext(context, replace = false) {
  if (!replace) return finish(() => call("context.open", {contextId: context.id}));
  return parkThrough(currentContext(), t("paletteSwitch"), "context.switch", {contextId: context.id});
}

// Runs a command that parks the window of `parked` on its way. It asks first when saved tabs would be lost.
// `view` gives what counts of a context for the command.
function parkThrough(context, label, method, params, {saving = save => save(), view = item => item} = {}) {
  const parked = view(context);
  const lost = parked.drops ?? [];
  const run = async () => {
    let isStale = false;
    await finish(() =>
      saving(() => call(method, {...params, ...parkLossParams(lost)})).catch(error => {
        isStale = error.code === "savedTabsNotOpen";
        throw error;
      }),
    );
    const known = isStale && (await refreshParked(parked, view));
    if (known) parkThrough(known, label, method, params, {saving, view});
  };
  if (!lost.length) return run();
  const dialog = $("park-dialog");
  showNamed($("park-title"), t("paletteParkTitle", "{0}"), parked.name);
  showParkLoss($("park-loss"), lost, parked.older, () => openMissingTabs(parked));
  $("park-description").hidden = true;
  const confirm = $("park-confirm");
  confirm.value = "park";
  confirm.textContent = label;
  const focused = document.activeElement;
  dialog.returnValue = "";
  dialog.onclose = () => {
    focused?.focus?.();
    if (dialog.returnValue === confirm.value) return run();
  };
  dialog.showModal();
}

// Closes the question and opens the saved tabs in the context's window.
function openMissingTabs(context) {
  $("park-dialog").close("");
  return finish(() => call("context.open-missing", {windowId: context.windowId}));
}

// The context as it is now, after the background found more saved tabs to lose than this page knew. Null if it finds none.
async function refreshParked({id}, view = item => item) {
  contexts = await call("context.list").catch(() => contexts);
  const context = contexts.find(item => item.id === id);
  return context && view(context).drops?.length ? context : null;
}

function contextItem(context) {
  const current = context.windowId === windowId;
  const open = context.windowId !== null;
  return {
    kind: "context",
    group: "contexts",
    context,
    label: context.name,
    note: context.note ?? "",
    meta: current ? t("paletteCurrentWindow") : open ? countLabel(context.tabs) : tp("paletteSavedTabs", context.tabs),
    haystack: `${context.name} ${context.note ?? ""}`.toLowerCase(),
    primaryLabel: current ? t("paletteRename") : t("paletteOpen"),
    run: () => (current ? startRename(context) : openContext(context)),
    altLabel: !open && canReplace() ? t("paletteSwitch") : null,
    altTitle: !open && canReplace() ? t("paletteParkAndSwitchDetail", currentContext().name) : "",
    alt: () => openContext(context, true),
    closeLabel: t("parkContext"),
    closeTitle: t("parkContextTooltip"),
    closeIcon: "park",
    close: () => confirmContextClose(context),
    actions: () => contextActions(context),
  };
}

async function copyContext(context) {
  await tabsLoad;
  const count = await writeTabLinks(contextTabs(context), true);
  if (!count) throw new Error(t("paletteNoLinks"));
}

function contextActions(context) {
  const current = context.windowId === windowId;
  const open = context.windowId !== null;
  const count = countLabel(context.tabs);
  const rename = {shortcut: pageKey("rename", IS_MAC)};
  const list = [];
  if (current)
    list.push(action(t("paletteRename"), "pen", t("paletteRenameCurrentDetail"), () => startRename(context), rename));
  else if (open)
    list.push(
      action(t("paletteOpen"), "window", t("paletteOpenWindowDetail"), () => openContext(context), {
        shortcut: "Enter",
      }),
    );
  else {
    list.push(
      action(
        t("paletteOpenInNewWindow"),
        "window",
        context.tabs ? t("paletteReopenAll", count) : t("paletteOpenEmptyDetail"),
        () => openContext(context),
        {shortcut: "Enter"},
      ),
    );
    if (canReplace()) {
      list.push(
        action(
          t("paletteSwitch"),
          "replace",
          t("paletteParkAndSwitchDetail", currentContext().name),
          () => openContext(context, true),
          {shortcut: MOD_ENTER},
        ),
      );
    }
  }
  if (!current) {
    const label = byTarget(t("paletteMoveCurrentHere"), t("paletteMoveSelectedOneHere"), t("paletteMoveSelectedHere"));
    list.push(
      action(label, "move", t("paletteMoveInto", context.name), () =>
        finish(async () => {
          const targets = await actionTabs();
          await call("tab.move", {
            contextId: context.id,
            tabIds: targets.map(tab => tab.id),
            includeDescendants: false,
          });
        }),
      ),
    );
    list.push(
      action(t("paletteRename"), "pen", t("paletteRenameDetail", context.name), () => startRename(context), rename),
    );
  }
  list.push(
    action(
      context.note ? t("paletteEditNote") : t("paletteAddNote"),
      "note",
      t("paletteContextNoteDetail"),
      () => startContextNote(context),
      {shortcut: pageKey("note", IS_MAC)},
    ),
  );
  list.push(
    action(t("paletteCopyAllMarkdown"), "copy", t("paletteCopyAllMarkdownDetail", count), () =>
      finish(() => copyContext(context)),
    ),
  );
  if (current && typeof sidebar?.toggleSelectionMode === "function") {
    list.push(
      action(t("paletteSelectInSidebar"), "select", t("paletteSelectInSidebarDetail"), () =>
        finish(async () => sidebar.toggleSelectionMode()),
      ),
    );
  }
  list.push(action(t("archiveMenu"), "archive", t("archiveMenuDetail"), () => startContextNote(context, true)));
  if (open) {
    list.push(
      action(t("parkContext"), "park", t("parkContextDetail"), () => confirmContextClose(context), {
        shortcut: CLOSE_KEY,
      }),
    );
  } else {
    list.push(
      action(
        t("paletteDeletePermanentlyMenu"),
        "close",
        t("paletteDeleteDetail", count),
        () => confirmContextClose(context),
        {danger: true},
      ),
    );
  }
  return list;
}

// A context without an ID is this window before it has a name. It gets the name only as it parks.
function confirmContextClose(context) {
  if (busy) return;
  const deleting = context.windowId === null;
  const lost = deleting ? [] : (context.drops ?? []);
  const explains = deleting || askBeforeParking;
  if (!explains && !lost.length) return closeContext(context, false);
  const dialog = $("park-dialog");
  showNamed($("park-title"), deleting ? t("paletteDeleteTitle", "{0}") : t("paletteParkTitle", "{0}"), context.name);
  $("park-description").textContent = deleting
    ? tp("paletteDeleteDescription", context.tabs)
    : t("paletteParkDescription");
  $("park-description").hidden = !explains;
  showParkLoss($("park-loss"), lost, context.older, () => openMissingTabs(context));
  const confirm = $("park-confirm");
  confirm.value = deleting ? "delete" : "park";
  confirm.textContent = deleting ? t("paletteDeletePermanently") : t("parkContext");
  dialog.returnValue = "";
  dialog.onclose = async () => {
    if (dialog.returnValue !== confirm.value) {
      search.focus();
      return;
    }
    await closeContext(context, deleting);
  };
  dialog.showModal();
}

async function closeContext(context, deleting) {
  busy = true;
  let isStale = false;
  try {
    if (deleting) {
      await call("context.delete", {contextId: context.id, expectedTabs: context.tabs});
      contexts = contexts.filter(item => item.id !== context.id);
      tabs = tabs.filter(tab => tab.contextId !== context.id);
      status.textContent = t("paletteDeleted", context.name);
    } else {
      const params = {
        windowId: context.windowId,
        ...(context.id ? {contextId: context.id} : {name: context.name}),
        ...parkLossParams(context.drops ?? []),
      };
      const park = () => call("context.park", params);
      const result = await (context.draft ? context.draft.saving(park) : park());
      if (result.saved) {
        context.windowId = null;
        context.drops = [];
        context.tabs = result.tabs;
        // An untouched empty context stays empty: its blank tab was not saved.
        if (!result.tabs) tabs = tabs.filter(tab => tab.contextId !== context.id);
        for (const tab of tabs) if (tab.contextId === context.id) tab.windowId = null;
      }
      status.textContent = t("contextParked", context.name);
    }
    if (step) leaveSteps();
    render();
  } catch (error) {
    status.textContent = error.message;
    if (!deleting && error.code === "windowNotClosed") parkWhenClosed(context);
    isStale = error.code === "savedTabsNotOpen";
  } finally {
    busy = false;
    search.focus();
  }
  const known = isStale && (await refreshParked(context));
  if (!known) return;
  status.textContent = "";
  render({keepActive: true});
  confirmContextClose(known);
}

// The window can still close when the user answers its page's leave prompt. The context was saved, so it is parked.
function parkWhenClosed(context) {
  const closing = context.windowId;
  const listener = removedId => {
    if (removedId !== closing) return;
    browser.windows.onRemoved.removeListener(listener);
    if (context.windowId !== closing) return;
    context.windowId = null;
    for (const tab of tabs) if (tab.contextId === context.id) tab.windowId = null;
    status.textContent = t("contextParked", context.name);
    if (!step || step.type === "actions" || step.type === "move") render({keepActive: true});
  };
  browser.windows.onRemoved.addListener(listener);
}

// ---------- Tabs ----------
function tabItem(tab) {
  const saved = tab.windowId === null;
  return {
    kind: "tab",
    group: "tabs",
    source: saved ? "saved" : tab.discarded ? "unloaded" : "tab",
    tab,
    label: tab.title,
    meta: tab.contextName ?? "",
    url: tab.url,
    haystack:
      `${tab.title} ${(tab.label && tab.pageTitle) || ""} ${tab.url ?? ""} ${tab.contextName ?? ""} ${tab.note ?? ""}`.toLowerCase(),
    primaryLabel: saved ? t("paletteReopenContext") : t("paletteGoToTab"),
    run: () => finish(() => call("tab.reveal", {tabId: tab.tabId, contextId: tab.contextId, windowId: tab.windowId})),
    closeLabel: saved ? t("paletteRemoveSavedTab") : t("menuCloseTab"),
    closeIcon: "close",
    close: () => closeTab(tab),
    actions: () => tabActions(tab),
  };
}

function linkItemActions(context, ops) {
  return paletteTabItemActions(context, ops).map(entry =>
    action(entry.label, entry.icon, entry.detail, entry.run, {
      shortcut: entry.id === "close" ? entry.shortcut : pageKey(entry.id, IS_MAC),
      danger: entry.danger,
    }),
  );
}

function copyLinks(list, markdown) {
  return finish(async () => {
    if (!(await writeTabLinks(list, markdown))) throw new Error(t("paletteNoLinks"));
  });
}

function bookmarkItem(bookmark) {
  const open = () => finish(() => browser.tabs.create({windowId, url: bookmark.url, active: true}));
  return {
    kind: "tab",
    group: "tabs",
    source: "bookmark",
    label: bookmark.title,
    meta: bookmark.location,
    url: bookmark.url,
    haystack: `${bookmark.title} ${bookmark.location} ${bookmark.url}`.toLowerCase(),
    primaryLabel: t("paletteOpenInNewTab"),
    run: open,
    actions: () => [
      action(t("paletteOpenInNewTab"), "window", t("paletteOpenInNewTabDetail"), open, {shortcut: "Enter"}),
      ...linkItemActions({source: "bookmark", title: bookmark.title, url: bookmark.url}, {copy: copyLinks}),
    ],
  };
}

function closedItem({sessionId, title, url, closedAt}) {
  const restore = () => finish(() => call("tab.closed.restore", {sessionId}));
  return {
    kind: "tab",
    group: "tabs",
    source: "closed",
    label: title,
    meta: ago(closedAt) && t("paletteClosedAgo", ago(closedAt)),
    url,
    closedAt,
    haystack: `${title} ${url ?? ""}`.toLowerCase(),
    primaryLabel: t("paletteRestore"),
    run: restore,
    actions: () => [
      action(t("paletteRestore"), "undo", t("paletteRestoreDetail"), restore, {shortcut: "Enter"}),
      ...linkItemActions({source: "closed", title, url}, {copy: copyLinks}),
    ],
  };
}

// More than one tab closed from one live result is a branch, which Undo close branch can restore.
function closedMessage(closed) {
  const message = tp("sidebarClosedTabs", closed);
  return closed > 1 ? `${message} ${t("paletteClosedBranchUndoHint", t("commandUndo"))}` : message;
}

async function closeTab(tab, {includeDescendants = false} = {}) {
  if (busy) return;
  busy = true;
  status.textContent = "";
  try {
    const live = tab.windowId !== null;
    const {closed} = await keepKeyboard(windowId, () =>
      call("tab.close", {
        tabIds: [tab.tabId],
        contextId: tab.contextId,
        windowId: tab.windowId,
        ...(live && (includeDescendants ? {includeDescendants} : {includeFoldedBranches: true})),
      }),
    );
    const branch = live && (includeDescendants || tab.folded) ? descendantsOf(tab) : new Set();
    tabs = tabs.filter(item => item !== tab && !branch.has(item));
    for (const child of tabs)
      if (child.parentId === tab.tabId && child.contextId === tab.contextId) child.parentId = tab.parentId;
    if (step) leaveSteps();
    if (live) {
      status.textContent = closedMessage(closed);
      if (closed > 1) branchUndoAvailable = true;
    }
    contexts = await call("context.list");
    // When its window closed, the tabs the context has saved are its results from now on.
    const context = contexts.find(item => item.id === tab.contextId);
    const listed = live && context?.windowId === null && context.tabs > 0;
    if (listed) await loadTabs();
    if (!live) {
      const emptied = context?.tabs === 0;
      status.textContent = emptied
        ? t("paletteRemovedLastSavedTab", tab.contextName)
        : tp("paletteRemovedSavedTabs", closed, [tab.contextName]);
    }
    render({keepActive: true});
    if (live) await refreshRecentlyClosed();
  } catch (error) {
    status.textContent = error.message;
  } finally {
    busy = false;
    search.focus();
  }
}

function tabActions(tab) {
  const reveal = () =>
    finish(() => call("tab.reveal", {tabId: tab.tabId, contextId: tab.contextId, windowId: tab.windowId}));
  const openBeside = place =>
    finish(async () => {
      const opened = await call("tab.open", {windowId: tab.windowId, url: "about:newtab", ...place});
      if (tab.windowId !== windowId) await call("tab.reveal", {windowId: tab.windowId, tabId: opened.id});
    });
  const saved = tab.windowId === null;
  const source = saved ? "saved" : tab.discarded ? "unloaded" : "tab";
  const live = {windowId: tab.windowId, tabIds: [tab.tabId]};
  const primary = saved
    ? action(t("paletteReopenAndShow"), "window", t("paletteReopenAndShowDetail", tab.contextName), reveal, {
        shortcut: "Enter",
      })
    : action(
        t("paletteGoToTab"),
        "window",
        tab.windowId === windowId ? t("paletteGoToTabHere") : t("paletteGoToTabThere", tab.contextName),
        reveal,
        {shortcut: "Enter"},
      );
  return [
    primary,
    ...linkItemActions(
      {
        source,
        tab,
        title: tab.title,
        url: tab.url,
        childCount: saved ? 0 : childrenOf(tab).length,
        closeKey: CLOSE_KEY,
        containers: Containers.any(),
      },
      {
        move: () => startMove([{id: tab.tabId, title: tab.title, url: tab.url}], tab.windowId),
        copy: copyLinks,
        note: target => startNote(target),
        openNoteLinks: (_target, urls) =>
          pickNoteLink(t("noteChooseLink"), urls, url =>
            saved ? finish(() => call("tab.open", {url})) : openBeside({parentId: tab.tabId, url}),
          ),
        rename: target => startTabName(target),
        pin: (_target, pinned) => finish(() => call("tab.pin", {...live, pinned})),
        mute: (_target, muted) => finish(() => call("tab.mute", {...live, muted})),
        reload: () => finish(() => call("tab.reload", live)),
        newTabBelow: () => openBeside({afterId: tab.tabId}),
        newChildTab: () => openBeside({parentId: tab.tabId}),
        newTabInContainer: () =>
          pickContainer(t("menuNewTabInContainer"), container =>
            openBeside({afterId: tab.tabId, containerId: container.id}),
          ),
        reopenInContainer: () =>
          pickContainer(
            t("menuReopenInContainer"),
            container => finish(() => reopenInContainer({...live, containerId: container.id})),
            [tab],
          ),
        duplicate: () => finish(() => call("tab.duplicate", live)),
        fold: (_target, folded) => finish(() => call("tab.fold", {windowId: tab.windowId, tabId: tab.tabId, folded})),
        unload: () => finish(() => call("tab.unload", live)),
        addToGroup: () => startGroupPick([{id: tab.tabId, title: tab.title, url: tab.url}], tab.windowId),
        removeFromGroup: () => finish(() => call("group.remove", live)),
        closeBranch: target => closeTab(target, {includeDescendants: true}),
        close: target => closeTab(target),
      },
    ),
  ];
}

// ---------- Commands ----------
// Listed after the command for all tabs with a similar name, so that a search for a word of both finds that one first.
const SIDEBAR_TAB_COMMANDS = new Set(["select-tab", "toggle-note"]);
// Commands that close tabs are found only by their names and hidden words, so Enter never closes a tab for a word of a
// description.
const CLOSING_COMMANDS = new Set(["close", "close-branch", "close-group"]);

function commandEntries() {
  const tabAction = async (method, params = {}) => {
    const targets = await actionTabs();
    await call(method, {tabIds: targets.map(tab => tab.id), ...params});
  };
  const current = currentContext();
  const targetIds = new Set(previewTargets().map(target => target.id));
  const targets = tabs.filter(tab => tab.windowId === windowId && targetIds.has(tab.tabId));
  const branches = targets.filter(tab => childrenOf(tab).length);
  // The one tab that a command for a single tab is for.
  const target = targetIds.size === 1 ? targets[0] : undefined;
  const inSidebar = typeof sidebar?.toggleSelectionMode === "function";
  const tabCommands = paletteTabCommands(
    {
      byTarget,
      branches,
      multiple: selection.length > 1,
      pinned: targetsShare("pinned"),
      muted: targetsShare("muted"),
      target,
      childCount: target ? childrenOf(target).length : 0,
      unloadable: targets.some(tab => !tab.active && !tab.discarded),
      inSidebar,
      selected: selection.length > 0,
      rowVisible: inSidebar && !!target && sidebar.rowVisible(target.tabId),
      noteShown: inSidebar && !!target && sidebar.noteShown(target.tabId),
      alwaysShowNotes,
      fullNote: targetIds.size === 1 ? sidebar?.fullNote?.([...targetIds][0]) : undefined,
      containers: Containers.any(),
      grouped: tabs.some(
        tab => tab.windowId === windowId && tab.groupId && previewTargets().some(target => target.id === tab.tabId),
      ),
    },
    {
      foldSelection: folded =>
        finish(async () => {
          for (const tab of branches) await call("tab.fold", {tabId: tab.tabId, folded});
        }),
      duplicateSelection: () => finish(() => tabAction("tab.duplicate")),
      pinSelection: pinned => finish(() => tabAction("tab.pin", {pinned})),
      newTabBelowSelection: () =>
        finish(async () => {
          const targets = await actionTabs();
          await call("tab.open", {url: "about:newtab", afterId: targets.at(-1).id});
        }),
      newChildTabSelection: () =>
        finish(async () => {
          const targets = await actionTabs();
          await call("tab.open", {url: "about:newtab", parentId: targets.at(-1).id});
        }),
      newTabInContainerSelection: () =>
        pickContainer(t("menuNewTabInContainer"), container =>
          finish(async () => {
            const targets = await actionTabs();
            await call("tab.open", {url: "about:newtab", afterId: targets.at(-1).id, containerId: container.id});
          }),
        ),
      reopenSelectionInContainer: () => {
        const ids = new Set(previewTargets().map(target => target.id));
        const targets = tabs.filter(tab => tab.windowId === windowId && ids.has(tab.tabId) && opensInContainer(tab));
        return pickContainer(
          selection.length > 1 ? t("menuReopenSelectedInContainer") : t("menuReopenInContainer"),
          container =>
            finish(async () => {
              const tabIds = (await actionTabs()).map(tab => tab.id);
              await reopenInContainer({tabIds, containerId: container.id});
            }),
          targets,
        );
      },
      reloadSelection: () => finish(() => tabAction("tab.reload")),
      muteSelection: muted => finish(() => tabAction("tab.mute", {muted})),
      reopenClosedTab: () => finish(() => call("tab.closed.restore", {latest: true})),
      unloadSelection: () => finish(() => tabAction("tab.unload")),
      moveSelection: async () => startMove(await actionTabs(), windowId),
      moveBranch: async () => startMove(await actionTabs(), windowId, true),
      groupSelection: async () => startGroupPick(await actionTabs(), windowId),
      ungroupSelection: () => finish(() => tabAction("group.remove")),
      copySelection: markdown =>
        finish(async () => {
          if (!(await writeTabLinks(await actionTabs(), markdown))) throw new Error(t("paletteNoLinks"));
        }),
      closeSelection: () =>
        finish(async () => {
          await call("tab.close", {tabIds: (await actionTabs()).map(tab => tab.id), includeFoldedBranches: true});
        }),
      closeBranchSelection: () => finish(() => tabAction("tab.close", {includeDescendants: true})),
      renameSelection: async () => startTabName(await targetTab()),
      noteSelection: async () => startNote(await targetTab()),
      toggleNote: ({tabId}) => finish(async () => sidebar.toggleNote({id: tabId})),
      toggleSelected: ({tabId}) => finish(async () => sidebar.toggleSelected({id: tabId})),
      openNoteLinks: (tab, urls) =>
        pickNoteLink(t("noteChooseLink"), urls, url => finish(() => call("tab.open", {url, parentId: tab.tabId}))),
      toggleFullNote: () => finish(async () => sidebar.toggleNote({id: [...targetIds][0]})),
    },
  ).map(({id, label, detail, icon: iconName, run, usesTabs, keywords}) => [
    id,
    label,
    detail,
    iconName,
    run,
    usesTabs,
    keywords,
  ]);
  const group = targetGroup();
  const groupCommands = group
    ? groupActionSections(group, windowTabsOf(group).length, groupOperations)
        .flat()
        .map(({id, label, detail, icon: iconName, run}) => [id, label, detail, iconName, run])
    : [];
  const groupRow = group?.note && inSidebar && !alwaysShowNotes ? {id: sidebar.groupRowId(group)} : null;
  const groupUrls = noteUrls(group?.note);
  if (groupUrls.length) {
    groupCommands.push([
      "group-note-link",
      groupUrls.length === 1 ? t("groupNoteOpenLink") : t("groupNoteChooseLink"),
      groupUrls.join(" "),
      "open",
      () => pickNoteLink(t("groupNoteChooseLink"), groupUrls, url => groupOperations.openNoteLink(group, url)),
    ]);
  }
  const contextUrls = noteUrls(current?.note);
  const fullGroupNote = group && sidebar?.fullNote?.(sidebar.groupRowId(group));
  if (fullGroupNote !== undefined) {
    groupCommands.push([
      "full-group-note",
      fullGroupNote ? t("commandShowLessOfGroupNote") : t("commandShowFullGroupNote"),
      t("commandFullNoteDetail"),
      "note",
      () => finish(async () => sidebar.toggleNote({id: sidebar.groupRowId(group)})),
    ]);
  }
  const commands = [
    [
      "new-tab",
      t("commandNewTab"),
      t("commandNewTabDetail"),
      "plus",
      () => finish(() => call("tab.open", {url: "about:newtab"})),
    ],
    ...tabCommands.filter(([id]) => !SIDEBAR_TAB_COMMANDS.has(id)),
    ...groupCommands,
    ["new-context", t("commandNewContext"), t("commandNewContextDetail"), "plus", () => startCreate()],
    [
      "rename",
      current ? t("commandRename") : t("paletteNameWindow"),
      current ? t("commandRenameDetail", current.name) : t("commandNameWindowDetail"),
      "pen",
      // On first run the typed text is no search but the name to give.
      () => (current ? startRename(current) : startRename(null, hasNoContexts() ? search.value.trim() : "")),
    ],
    ...(current
      ? [
          [
            "context-note",
            current.note ? t("commandEditContextNote") : t("commandContextNote"),
            t("commandContextNoteDetail", current.name),
            "note",
            () => startContextNote(current),
          ],
        ]
      : []),
    // Shows the note in this window's open sidebar.
    ...(current?.note && !alwaysShowNotes && typeof sidebar?.toggleContextNote === "function"
      ? [
          [
            "toggle-context-note",
            sidebar.contextNoteShown() ? t("sidebarHideContextNote") : t("sidebarShowContextNote"),
            t("commandToggleContextNoteDetail"),
            "note",
            () => finish(async () => sidebar.toggleContextNote()),
          ],
        ]
      : []),
    ...(contextUrls.length
      ? [
          [
            "context-note-link",
            contextUrls.length === 1 ? t("contextNoteOpenLink") : t("contextNoteChooseLink"),
            contextUrls.join(" "),
            "open",
            () => pickNoteLink(t("contextNoteChooseLink"), contextUrls, url => finish(() => call("tab.open", {url}))),
          ],
        ]
      : []),
    [
      "park-context",
      t("parkContext"),
      current ? t("parkContextDetail") : t("commandParkUnnamedDetail"),
      "park",
      () => (current ? confirmContextClose(current) : startParkUnnamed()),
    ],
    ...(current
      ? [
          [
            "archive-context",
            t("archiveMenu"),
            t("commandArchiveDetail", current.name),
            "archive",
            () => startContextNote(current, true),
          ],
        ]
      : []),
    [
      "toggle-park-question",
      askBeforeParking ? t("commandParkWithoutAsking") : t("commandAskBeforeParking"),
      t("commandParkQuestionDetail"),
      "park",
      () => finish(() => ParkConfirmPreference.set(!askBeforeParking)),
    ],
    // toggle must run inside the key press or click, so nothing may be awaited before it.
    [
      "toggle-sidebar",
      t("commandToggleSidebar"),
      t("commandToggleSidebarDetail"),
      "sidebar",
      () => finish(() => browser.sidebarAction.toggle()),
    ],
    ...(inSidebar
      ? [
          [
            "select-tabs",
            t("paletteSelectInSidebar"),
            t("paletteSelectInSidebarDetail"),
            "select",
            () => finish(async () => sidebar.toggleSelectionMode()),
          ],
          ...tabCommands.filter(([id]) => id === "select-tab"),
          ...(sidebar.hasVisibleTabs()
            ? [
                [
                  "select-visible",
                  sidebar.allVisibleSelected() ? t("commandDeselectVisible") : t("commandSelectVisible"),
                  t("commandSelectVisibleDetail"),
                  "select",
                  () => finish(async () => sidebar.toggleVisibleTabs()),
                ],
              ]
            : []),
        ]
      : []),
    [
      "toggle-tab-age",
      showTabAge ? t("commandHideTabAge") : t("commandShowTabAge"),
      t("commandTabAgeDetail", ageExamples()),
      "sidebar",
      () => finish(() => TabAgePreference.set(!showTabAge)),
    ],
    [
      "toggle-notes",
      alwaysShowNotes ? t("commandHideAllNotes") : t("commandShowAllNotes"),
      t("commandAllNotesDetail"),
      "note",
      () => finish(() => AlwaysShowNotesPreference.set(!alwaysShowNotes)),
    ],
    ...tabCommands.filter(([id]) => id === "toggle-note"),
    ...(groupRow && sidebar.rowVisible(groupRow.id)
      ? [
          [
            "toggle-group-note",
            sidebar.noteShown(groupRow.id) ? t("commandHideGroupNote") : t("commandShowGroupNote"),
            t("commandToggleGroupNoteDetail"),
            "note",
            () => finish(async () => sidebar.toggleNote(groupRow)),
          ],
        ]
      : []),
    [
      "toggle-fold-button",
      foldButton === "icon" ? t("commandFoldButtonCount") : t("commandFoldButtonIcon"),
      t("commandFoldButtonDetail"),
      "sidebar",
      () => finish(() => FoldButtonPreference.set(foldButton === "icon" ? "count" : "icon")),
    ],
    [
      "toggle-click-folds",
      clickFolds ? t("commandClickFoldsOff") : t("commandClickFoldsOn"),
      t("commandClickFoldsDetail"),
      "sidebar",
      () => finish(() => ClickFoldsPreference.set(!clickFolds)),
    ],
    ["search-tabs", t("commandSearchTabs"), t("commandSearchTabsDetail"), "search", () => setScope("tabs")],
    [
      "previous-tab",
      t("commandPreviousTab"),
      t("commandPreviousTabDetail"),
      "undo",
      () => finish(() => call("tab.previous")),
    ],
    [
      "search-archive",
      t("commandSearchArchive"),
      t("commandSearchArchiveDetail"),
      "search",
      () => finish(() => browser.tabs.create({url: browser.runtime.getURL("archive.html")})),
    ],
    ...(branchUndoAvailable
      ? [["undo", t("commandUndo"), t("commandUndoDetail"), "undo", () => finish(() => call("branch.undo"))]]
      : []),
    ["approve-action", t("commandApproveAction"), t("commandApproveActionDetail"), "check", () => openApprovals()],
    ...(dataBlocked
      ? [
          [
            "allow-tool-data",
            t("commandAllowToolData"),
            t("commandAllowToolDataDetail"),
            "plug",
            () => finish(() => DataConsent.show(() => SettingsFocus.open("data-consent-allow"))),
          ],
        ]
      : []),
    [
      "local-clients",
      t("commandLocalClients"),
      t("commandLocalClientsDetail"),
      "gear",
      () => finish(() => browser.tabs.create({url: browser.runtime.getURL("options.html#clients-heading")})),
      false,
      t("commandToolsKeywords"),
    ],
    [
      "auto-approve",
      t("commandAutoApprove"),
      t("commandAutoApproveDetail"),
      "gear",
      () => finish(() => SettingsFocus.open("approve-everything")),
    ],
    [
      "action-event-log",
      t("commandActionEventLog"),
      t("commandActionEventLogDetail"),
      "log",
      () => finish(() => browser.tabs.create({url: browser.runtime.getURL("events.html")})),
    ],
    [
      "your-tabs",
      t("yourTabsTitle"),
      t("commandYourTabsDetail"),
      "chart",
      () => finish(() => browser.tabs.create({url: browser.runtime.getURL("tabs.html")})),
    ],
    [
      "action-analytics",
      t("commandActionAnalytics"),
      t("commandActionAnalyticsDetail"),
      "chart",
      () => finish(() => browser.tabs.create({url: browser.runtime.getURL("analytics.html")})),
    ],
    [
      "toggle-tab-dividers",
      tabDividers ? t("commandHideTabDividers") : t("commandShowTabDividers"),
      t("commandTabDividersDetail"),
      "sidebar",
      () => finish(() => TabDividersPreference.set(!tabDividers)),
    ],
    [
      "sidebar-density",
      t("commandDensity"),
      t("commandDensityDetail"),
      "sidebar",
      () =>
        chooseSetting(t("commandDensity"), t("commandDensityDetail"), SidebarDensityPreference, density, {
          compact: t("optionsDensityCompact"),
          default: t("optionsDensityDefault"),
          comfortable: t("optionsDensityComfortable"),
        }),
    ],
    [
      "new-tab-position",
      t("commandNewTabPosition"),
      t("commandNewTabPositionDetail"),
      "plus",
      () =>
        chooseSetting(
          t("commandNewTabPosition"),
          t("commandNewTabPositionDetail"),
          NewTabPositionPreference,
          newTabPosition,
          {
            root: t("optionsNewTabPositionRoot"),
            child: t("optionsNewTabPositionChild"),
            below: t("optionsNewTabPositionBelow"),
          },
        ),
    ],
    [
      "toggle-follow-moves",
      followMoves ? t("commandFollowMovesOff") : t("commandFollowMovesOn"),
      t("commandFollowMovesDetail"),
      "move",
      () => finish(() => FollowMovesPreference.set(!followMoves)),
    ],
    [
      "settings",
      t("settingsTitle"),
      t("commandSettingsDetail"),
      "gear",
      () => finish(() => browser.runtime.openOptionsPage()),
    ],
    [
      "getting-started",
      t("welcomeNav"),
      t("commandWelcomeDetail"),
      "check",
      () => finish(() => browser.tabs.create({url: browser.runtime.getURL("options.html#welcome")})),
    ],
    ...(gettingStartedShown
      ? [
          [
            "hide-getting-started",
            t("commandWelcomeHide"),
            t("commandWelcomeHideDetail"),
            "check",
            () => finish(() => call("first-run.set", {shown: false})),
          ],
        ]
      : []),
    [
      "connect-local-clients",
      t("commandConnectLocalClients"),
      HOST_PAIR_ALFRED ? t("commandConnectLocalClientsDetail") : t("commandConnectLocalClientsDetailNoAlfred"),
      "plug",
      () =>
        finish(async () => {
          const result = await browser.runtime.sendMessage({bridge: "connect"});
          if (!result.ok) throw new Error(replyError(result));
        }),
      false,
      t("commandToolsKeywords"),
    ],
    [
      "disconnect-local-clients",
      t("commandDisconnectLocalClients"),
      t("commandDisconnectLocalClientsDetail"),
      "plug",
      () =>
        finish(async () => {
          const result = await browser.runtime.sendMessage({bridge: "disconnect"});
          if (!result.ok) throw new Error(replyError(result));
        }),
      false,
      t("commandToolsKeywords"),
    ],
  ];
  commands.sort(([a], [b]) => {
    const first = commandUsage[a];
    const second = commandUsage[b];
    return (second?.count ?? 0) - (first?.count ?? 0) || (second?.lastUsedAt ?? 0) - (first?.lastUsedAt ?? 0);
  });
  // Second while tools get nothing: in view, but Enter in the empty palette still runs the most used command.
  const allow = commands.findIndex(([id]) => id === "allow-tool-data");
  if (allow !== -1) commands.splice(1, 0, ...commands.splice(allow, 1));
  return commands.map(([id, label, detail, iconName, runCommand, usesTabs = false, keywords = ""]) => ({
    kind: "command",
    group: "commands",
    id,
    label,
    detail,
    icon: iconName,
    keys: commandKeys[BUILT_IN_SHORTCUTS[id] ?? id],
    usesTabs,
    haystack: `${label} ${CLOSING_COMMANDS.has(id) ? "" : detail} ${keywords}`.toLowerCase(),
    primaryLabel: t("paletteRun"),
    run: async () => {
      commandUsage[id] = {count: (commandUsage[id]?.count ?? 0) + 1, lastUsedAt: Date.now()};
      void call("palette.command-used", {commandId: id}).catch(() => {});
      try {
        await runCommand();
      } catch (error) {
        status.textContent = error.message;
      }
    },
  }));
}

// ---------- Tab groups ----------
const groupOperations = {
  newTab: group =>
    finish(async () => {
      const tree = await call("tree.get");
      const last = tree.findLast(tab => tab.groupId === group.id && !tab.parentId);
      await call("tab.open", {url: "about:newtab", afterId: last?.id});
      if (group.collapsed) await call("group.update", {groupId: group.id, collapsed: false});
    }),
  collapse: (group, collapsed) => finish(() => call("group.update", {groupId: group.id, collapsed})),
  rename: group => {
    enterName({type: "tab-name", group}, `name:group:${group.id}`, group.title);
  },
  color: group =>
    enter({
      type: "actions",
      item: {kind: "command", label: groupName(group), detail: t("groupChangeColor")},
      list: [...groupColors()].map(([color, label]) =>
        action(label, group.color === color ? "check" : "group", "", () =>
          finish(() => call("group.update", {groupId: group.id, color})),
        ),
      ),
    }),
  note: group => enter({type: "note", group, note: group.note, draft: openDraft(`note:group:${group.id}`, group.note)}),
  openNoteLink: (group, url) =>
    finish(async () => {
      const last = (await call("tree.get")).findLast(tab => tab.groupId === group.id && !tab.parentId);
      await call("tab.open", {url, afterId: last?.id});
    }),
  move: group =>
    enter({
      type: "move",
      group,
      tabs: windowTabsOf(group).map(tab => ({id: tab.tabId, title: tab.title, url: tab.url})),
      sourceWindowId: windowId,
      descendants: false,
    }),
  ungroup: group => finish(() => call("group.ungroup", {groupId: group.id})),
  close: group => finish(() => call("group.close", {groupId: group.id})),
};

// Lists the values of a setting, with the current one checked.
function chooseSetting(label, detail, preference, current, names) {
  enter({
    type: "actions",
    item: {kind: "command", label, detail},
    list: preference.values.map(value => ({
      ...action(names[value], value === current ? "check" : "none", "", () => finish(() => preference.set(value))),
      meta: value === current ? t("paletteCurrentSetting") : "",
    })),
  });
  highlight(preference.values.indexOf(current));
}

// Tabs that still wait for their site stay as they are, and the palette stays open to say so.
async function reopenInContainer(params) {
  const {loading} = await call("tab.reopen-in-container", params);
  if (loading) throw new Error(tp("containerTabsLoading", loading));
}

// Opens the only link of a note, or asks which one.
function pickNoteLink(label, urls, open) {
  if (urls.length === 1) return open(urls[0]);
  enter({
    type: "actions",
    item: {kind: "command", label, detail: ""},
    list: urls.map(url => action(url, "open", "", () => open(url))),
  });
}

// Chooses a container for the action called `label`, without the one that all of `targets` are already in.
function pickContainer(label, run, targets) {
  enter({
    type: "actions",
    item: {kind: "command", label, detail: t("paletteContainerDetail")},
    list: Containers.choices(targets).map(container =>
      action(container.name, "no-container", "", () => run(container), {container}),
    ),
  });
}

// Chooses the group for tabs of one window: one of its groups, or a new one with the typed name.
async function startGroupPick(targets, targetWindowId) {
  enter({type: "group", tabs: targets, windowId: targetWindowId, groups: null});
  const groupStep = step;
  try {
    const list = await call("group.list", {windowId: targetWindowId});
    // A group that already has all of the tabs is no choice.
    const ids = new Set(targets.map(target => target.id));
    const current = tabs.filter(tab => tab.windowId === targetWindowId && ids.has(tab.tabId));
    groupStep.groups = list.filter(group => !current.length || current.some(tab => tab.groupId !== group.id));
    if (step === groupStep) renderLoaded();
  } catch (error) {
    if (step === groupStep) status.textContent = error.message;
  }
}

function groupChoices() {
  const {tabs: targets, windowId: targetWindowId, groups: list} = step;
  const name = search.value.trim();
  const params = {windowId: targetWindowId, tabIds: targets.map(tab => tab.id)};
  const choice = (label, iconName, detail, run) => ({...action(label, iconName, detail, run), kind: "group-choice"});
  return [
    ...filtered(
      (list ?? []).map(group => ({
        ...choice(groupName(group), "group", group.note.replace(/\s+/g, " ").trim(), () =>
          finish(() => call("group.add", {...params, groupId: group.id})),
        ),
        primaryLabel: t("paletteAddHere"),
      })),
      true,
    ),
    ...(name.length > 200
      ? []
      : [
          choice(
            name ? t("paletteNewGroupNamed", name) : t("paletteNewGroup"),
            "plus",
            t("paletteNewGroupDetail"),
            () => finish(() => call("group.create", {...params, title: name})),
          ),
        ]),
  ];
}

// ---------- Steps ----------
// Steps stack on top of the list. Each remembers where it came from, so Esc or ← returns there
// with the same query and highlight.
function enter(next, query = "") {
  const from = highlightedResult();
  if (step) {
    step.query = search.value;
    step.active = active;
    step.from = from;
    next.parent = step;
  } else {
    next.origin = {scope, query: search.value, active, from};
  }
  step = next;
  viewRevision++;
  search.value = query;
  active = 0;
  status.textContent = "";
  render();
  if (step.type !== "note") search.focus();
}

function goBack() {
  if (!step) return;
  viewRevision++;
  const previous = step;
  const {from} = previous.parent ?? previous.origin ?? {};
  step = previous.parent ?? null;
  if (step) {
    search.value = step.query ?? "";
    active = step.active ?? 0;
  } else {
    scope = previous.origin?.scope ?? scope;
    search.value = previous.origin?.query ?? "";
    active = previous.origin?.active ?? 0;
  }
  status.textContent = "";
  render({keepActive: true, from});
  // The user chose this result, so it also stays highlighted when more arrive.
  moved = true;
  search.focus();
  if (!step || (step.type !== "rename" && step.type !== "tab-name")) return;
  search.select();
}

function leaveSteps() {
  while (step) {
    const previous = step;
    step = previous.parent ?? null;
    if (!step) {
      scope = previous.origin?.scope ?? scope;
      search.value = previous.origin?.query ?? "";
      active = previous.origin?.active ?? 0;
      moved = true;
    }
  }
}

function startActions(item) {
  if (item?.actions) enter({type: "actions", item, list: item.actions()});
}

function startMove(targets, sourceWindowId, descendants = false) {
  enter({type: "move", tabs: targets, sourceWindowId, descendants});
}

// Opens a step that edits a name in the search field, with the text that was typed there and not saved before.
function enterName(next, key, saved, shown = saved) {
  next.draft = openDraft(key, saved, shown);
  enter(next, next.draft.text);
  $("draft-status").textContent = draftText(next.draft);
  search.select();
}

// With `typed`, the name for a window without one starts as the text of the search.
function startRename(context, typed = "") {
  const key = context ? `name:context:${context.id}` : `name:window:${windowId}`;
  enterName({type: "rename", context}, key, context?.name ?? "", context?.name ?? typed);
}

// Names a context that opens in a new window. Shares the rename step's field and checks.
function startCreate() {
  enter({type: "rename", context: null, create: true});
}

// Names this window before parking it. Shares the rename step's field and checks.
function startParkUnnamed() {
  enterName({type: "rename", context: null, park: true}, `park:window:${windowId}`, "");
}

function startTabName(tab) {
  enterName({type: "tab-name", tab, value: tab.title}, `name:tab:${tab.tabId}`, tab.label ?? "", tab.title);
}

async function startNote(tab) {
  enter({type: "note", tab, note: null});
  const noteStep = step;
  try {
    const {note} = await call("tab.note.get", {tabId: tab.tabId, windowId: tab.windowId, contextId: tab.contextId});
    if (step !== noteStep) return;
    noteStep.note = note;
    noteStep.draft = openDraft(`note:tab:${tab.tabId}`, note);
    renderPreview();
  } catch (error) {
    if (step === noteStep) status.textContent = error.message;
  }
}

// With `archive`, saving the note also archives the context.
async function startContextNote(context, archive = false) {
  enter({type: "note", context, archive, note: null});
  const noteStep = step;
  try {
    const {note} = await call("context.note.get", {contextId: context.id});
    if (step !== noteStep) return;
    noteStep.note = note;
    noteStep.draft = openDraft(`${archive ? "archive" : "note"}:context:${context.id}`, note);
    renderPreview();
  } catch (error) {
    if (step === noteStep) status.textContent = error.message;
  }
}

function renameProblem(name) {
  const context = step.context;
  if (!name) return t("paletteEnterName");
  if (name.length > 80) return t("paletteNameTooLong");
  if (contexts.some(other => other !== context && other.name.toLowerCase() === name.toLowerCase())) {
    return t("paletteNameInUse", name);
  }
  return "";
}

function commitRename() {
  const name = search.value.trim();
  const problem = renameProblem(name);
  if (problem) {
    status.textContent = problem;
    return;
  }
  const {context, create, park, draft} = step;
  if (park) return confirmContextClose({name, windowId, draft});
  if (create) return finish(() => call("context.create", {name}));
  finish(() =>
    draft.saving(() =>
      context ? call("context.rename", {contextId: context.id, name}) : call("context.bind", {name}),
    ),
  );
}

function commitNote(note) {
  const {tab, context, group, archive, draft} = step;
  if (archive) {
    const params = {contextId: context.id, note};
    return parkThrough(context, t("archiveConfirm"), "context.archive", params, {
      saving: save => draft.saving(save),
      view: item => (item.archive ? {...item, ...item.archive, older: false} : item),
    });
  }
  const save = () => {
    if (group) return call("group.note.set", {groupId: group.id, note});
    if (context) return call("context.note.set", {contextId: context.id, note});
    return call("tab.note.set", {tabId: tab.tabId, windowId: tab.windowId, contextId: tab.contextId, note});
  };
  finish(() => draft.saving(save));
}

function tabNameUnchanged() {
  return search.value === step.value && !groupPageOutdated(step.tab);
}

function tabNameProblem(name) {
  if (step.group) return name.length > 200 ? t("error_groupTitleLength") : "";
  const {tab} = step;
  if (tabNameUnchanged()) return "";
  if (tab.group && !name) return t("paletteEnterName");
  // Page titles and imported names can be longer than a new name may be.
  return name.length > 200 && name !== tab.pageTitle && name !== tab.label ? t("paletteTabNameTooLong") : "";
}

// What saving the name in the field does.
function tabNameResult(name) {
  const {tab} = step;
  const unchanged = tabNameUnchanged();
  if (!tab.group && (!name || name === (tab.pageTitle || tab.url) || (unchanged && !tab.label))) {
    return showsUrlUnnamed(tab) ? t("paletteTabNameShowsUrl") : t("paletteTabNameShowsPageTitle");
  }
  // While a group page shows an older name than its row, saving changes one of them.
  return unchanged || (!groupPageOutdated(tab) && name === (tab.group ? tab.pageTitle : tab.label))
    ? t("paletteUnchanged")
    : t("paletteTabSavesAs", name);
}

function commitTabName() {
  const name = search.value.trim();
  const problem = tabNameProblem(name);
  if (problem) {
    status.textContent = problem;
    return;
  }
  const {tab, group, draft} = step;
  if (group) {
    finish(() => draft.saving(() => call("group.update", {groupId: group.id, title: name})));
    return;
  }
  if (tabNameUnchanged()) return finish(() => {});
  const params = {tabId: tab.tabId, windowId: tab.windowId, contextId: tab.contextId, name};
  finish(() => draft.saving(() => call("tab.name.set", params)));
}

function renameTitle() {
  if (step.create) return t("commandNewContext");
  if (step.park) return t("parkContext");
  return step.context ? t("paletteRenameTitle", step.context.name) : t("paletteNameWindow");
}

// What a step names, or writes a note for.
function stepTitle() {
  return step.context ? step.context.name : step.group ? groupName(step.group) : step.tab.title;
}

// Moves the step's tabs, or its whole group.
function commitMoveTo(destination) {
  const {tabs: targets, sourceWindowId, descendants, group} = step;
  finish(() =>
    call(group ? "group.move" : "tab.move", {
      windowId: sourceWindowId,
      ...destination,
      ...(group ? {groupId: group.id} : {tabIds: targets.map(tab => tab.id), includeDescendants: descendants}),
    }),
  );
}

// The typed text as a new destination, when it is a valid name no context uses yet.
function newContextDestination() {
  const name = search.value.trim();
  if (!name || name.length > 80 || contexts.some(context => context.name.toLowerCase() === name.toLowerCase()))
    return [];
  return [
    {
      kind: "new-destination",
      icon: "plus",
      context: {name},
      label: t("paletteMoveToNewContext", name),
      detail: t("paletteMoveToNewContextDetail"),
      primaryLabel: t("paletteCreateAndMove"),
      run: () => commitMoveTo({newContextName: name}),
    },
  ];
}

function moveDestinations() {
  return sortContexts(contexts, uiLanguage)
    .filter(context => context.windowId !== step.sourceWindowId)
    .map(context => ({
      kind: "destination",
      context,
      label: context.name,
      note: context.note ?? "",
      meta: context.windowId !== null ? countLabel(context.tabs) : tp("paletteSavedTabs", context.tabs),
      haystack: `${context.name} ${context.note ?? ""}`.toLowerCase(),
      primaryLabel: t("paletteMoveHere"),
      run: () => commitMoveTo({contextId: context.id}),
    }));
}

// ---------- Sources ----------
async function loadBookmarks() {
  if (!bookmarkLoad) {
    bookmarkLoad = browser.bookmarks
      .getTree()
      .then(roots => {
        const items = [];
        function visit(nodes, folders) {
          for (const node of nodes) {
            if (node.url) {
              items.push(bookmarkItem({title: node.title || node.url, location: folders.join(" / "), url: node.url}));
            } else if (node.children) {
              visit(node.children, node.title ? [...folders, node.title] : folders);
            }
          }
        }
        visit(roots, []);
        bookmarkEntries = items;
      })
      .catch(error => {
        bookmarkLoad = undefined;
        throw error;
      });
  }
  await bookmarkLoad;
}

async function refreshBookmarks() {
  if (!includeBookmarks || !showsTabSources()) return;
  const revision = viewRevision;
  try {
    await loadBookmarks();
    if (revision === viewRevision && includeBookmarks) renderLoaded();
  } catch (error) {
    if (revision === viewRevision && includeBookmarks)
      status.textContent = t("paletteSourceError", [t("searchSourceBookmarks"), error.message]);
  }
}

async function toggleBookmarks() {
  if (busy || bookmarkBusy || !showsTabSources()) return;
  const revision = viewRevision;
  bookmarkBusy = true;
  updateSourceToggles();
  try {
    includeBookmarks = await SearchPreferences.set(!includeBookmarks);
    updateSourceToggles();
    if (showsTabSources()) render();
    await refreshBookmarks();
  } catch (error) {
    if (revision === viewRevision) status.textContent = error.message;
  } finally {
    bookmarkBusy = false;
    updateSourceToggles();
    if (revision === viewRevision) search.focus();
  }
}

async function refreshRecentlyClosed() {
  if (!showsTabSources() || !tabSources.closed) return;
  const revision = viewRevision;
  const request = ++closedRevision;
  const current = () => revision === viewRevision && request === closedRevision && tabSources.closed;
  try {
    const closed = await call("tab.closed.list");
    if (!current()) return;
    closedEntries = closed.map(closedItem);
    renderLoaded();
  } catch (error) {
    if (current()) status.textContent = t("paletteSourceError", [t("searchSourceClosed"), error.message]);
  }
}

async function toggleTabSource(source) {
  const button = $(`toggle-${source}`);
  if (busy || button.disabled || !showsTabSources()) return;
  const revision = viewRevision;
  const enabled = !tabSources[source];
  button.disabled = true;
  try {
    await browser.storage.local.set({[tabSourceKeys[source]]: enabled});
    tabSources[source] = enabled;
    if (source === "closed" && !enabled) {
      ++closedRevision;
      closedEntries = [];
    }
    if (showsTabSources()) render();
    if (revision === viewRevision) search.focus();
  } catch (error) {
    if (revision === viewRevision) status.textContent = error.message;
    return;
  } finally {
    button.disabled = false;
    updateSourceToggles();
  }
  if (source === "closed" && enabled) await refreshRecentlyClosed();
}

function shortcutCaps(shortcut) {
  return keyCaps(shortcutKeys(shortcut, IS_MAC));
}

// The action of a result that has this key, as its → list shows it.
function keyAction(item, shortcut) {
  return item?.actions?.().find(entry => entry.shortcut === shortcut);
}

function updateSourceToggles() {
  $("search-sources").hidden = !showsTabSources();
  const button = $("toggle-bookmarks");
  button.disabled = bookmarkBusy;
  button.setAttribute("aria-pressed", String(includeBookmarks));
  for (const [source, enabled] of Object.entries(tabSources)) {
    $(`toggle-${source}`).setAttribute("aria-pressed", String(enabled));
  }
  for (const [source, shortcut] of Object.entries(searchShortcuts)) {
    const toggle = $(`toggle-${source}`);
    if (shortcut) toggle.setAttribute("aria-keyshortcuts", shortcut);
    else toggle.removeAttribute("aria-keyshortcuts");
    const hint = $(`key-${source}`);
    const keys = shortcut ? shortcutKeys(shortcut, IS_MAC) : [];
    hint.replaceChildren(...(keys.length ? [keyCaps(keys)] : []));
    const names = keys.map(key => key.name);
    toggle.title = shortcut ? t("paletteShortcutTitle", names.join("+")) : "";
    hint.hidden = !shortcut;
  }
}

// ---------- Matching ----------
function filtered(list, sortByStart = false) {
  return SearchMatch.filter(list, search.value, sortByStart);
}

function contextItems() {
  return sortContexts(contexts, uiLanguage)
    .sort((a, b) => Number(b.windowId === windowId) - Number(a.windowId === windowId))
    .map(contextItem);
}

function tabItems() {
  return [
    ...tabs.filter(tab => tabSources.saved || tab.windowId !== null).map(tabItem),
    ...(tabSources.closed ? closedEntries : []),
    ...(includeBookmarks ? bookmarkEntries : []),
  ];
}

function hasNoContexts() {
  return !step && scope === "contexts" && contextsLoaded && !contexts.length;
}

// These came later than other commands with words like "show" and "note". Until they are used, they stay behind them, so
// that a search somebody knows still runs what it ran before.
const LATE_COMMANDS = new Set(["full-note", "full-group-note"]);
function foundCommands() {
  const found = filtered(commandEntries(), true);
  const late = ({id}) => LATE_COMMANDS.has(id) && !commandUsage[id];
  return [...found.filter(command => !late(command)), ...found.filter(late)];
}

function computeMatches() {
  groupTotals = {};
  if (step?.type === "actions") return filtered(step.list);
  if (step?.type === "move") return [...filtered(moveDestinations(), true), ...newContextDestination()];
  if (step?.type === "group") return groupChoices();
  if (step) return [];
  if (hasNoContexts()) return commandEntries().filter(command => command.id === "rename");
  if (scope === "contexts") return filtered(contextItems(), true);
  if (scope === "commands") return foundCommands();
  if (scope === "tabs") return filtered(tabItems());
  // All: a few results from each group. Tab opens the whole group.
  const cap = terms().length ? 5 : 3;
  return [
    ["contexts", filtered(contextItems(), true)],
    ["tabs", filtered(tabItems())],
    ["commands", foundCommands()],
  ].flatMap(([group, list]) => {
    groupTotals[group] = list.length;
    return list.slice(0, cap);
  });
}

// ---------- Rendering ----------
// Long result lists (thousands of tabs or bookmarks) render in batches. More options are appended
// when the highlight or scroll position nears the end, so every match stays reachable.
const renderBatch = 100;
let renderedCount = 0;
let renderTerms = [];

// Results are built anew each time, so the same one is found by what it stands for.
function resultKey({kind, source, id, tab, context, label, url, closedAt}) {
  if (tab) return JSON.stringify([kind, tab.contextId, tab.tabId]);
  return JSON.stringify([kind, id ?? context?.id ?? [source, label, url, closedAt]]);
}

function highlightedResult() {
  return {item: matches[active], list: matches, index: active};
}

// Where a highlighted result is now. When it is gone, the nearest one of its group that was listed with it, then the
// same place in the group, then the nearest result of another group.
function keptIndex({item, list, index}) {
  const same = matches.indexOf(item);
  if (same >= 0) return same;
  const places = new Map(matches.map((match, place) => [resultKey(match), place]));
  const near = [item, ...list.slice(index + 1), ...list.slice(0, index).reverse()];
  const place = items => items.map(other => places.get(resultKey(other))).find(found => found !== undefined);
  const first = matches.findIndex(match => match.group === item.group);
  const last = matches.findLastIndex(match => match.group === item.group);
  return (
    place(near.filter(other => other.group === item.group)) ??
    (first >= 0 ? Math.max(first, Math.min(index, last)) : (place(near) ?? Math.min(index, matches.length - 1)))
  );
}

// `from` is the highlighted result to stay on, and the list it was in.
function render({keepActive = false, from = null} = {}) {
  const previous = keepActive ? matches[active] : undefined;
  lastValue = search.value;
  if (!loaded) return renderChrome();
  holdMouse();
  matches = computeMatches();
  if (!keepActive && !from) moved = false;
  const kept = from?.item ? keptIndex(from) : previous ? matches.indexOf(previous) : -1;
  active = matches.length
    ? kept >= 0
      ? kept
      : Math.max(0, Math.min(keepActive ? active : 0, matches.length - 1))
    : -1;
  renderChrome();
  renderTerms = terms();
  renderedCount = 0;
  results.replaceChildren();
  results.hidden = step?.type === "rename" || step?.type === "tab-name" || step?.type === "note";
  if (hasNoContexts()) results.append(element("li", "empty", t("paletteNoContexts")));
  renderMore(Math.max(active, 0));
  if (!matches.length && !results.hidden) {
    results.append(
      element(
        "li",
        "empty",
        step?.type === "move"
          ? search.value.trim()
            ? t("paletteNoDestinations")
            : t("paletteTypeContextName")
          : tabsLoad && !tabs.length && scope === "tabs"
            ? t("paletteLoadingTabs")
            : t("paletteNoMatches"),
      ),
    );
  }
  highlight(active);
}

// Draws results that arrived by themselves, not after a key press. When they put another row under the highlight, keys
// pressed before it is drawn do not act on it.
function renderLoaded() {
  const highlighted = rowAt(active)?.textContent;
  render(moved ? {from: highlightedResult()} : {});
  if (rowAt(active)?.textContent === highlighted) return;
  drawnAt = Infinity;
  requestAnimationFrame(() => {
    drawnAt = performance.now();
  });
}

function renderChrome() {
  const placeholder =
    step?.type === "move"
      ? t("paletteSearchDestinations")
      : step?.type === "rename"
        ? t("paletteContextName")
        : step?.type === "tab-name"
          ? step.group
            ? t("groupNameLabel")
            : t("paletteTabName")
          : step?.type === "group"
            ? t("paletteSearchGroups")
            : step?.type === "actions"
              ? t("paletteSearchActions")
              : step?.type === "note"
                ? t("paletteNote")
                : SCOPES[scope].placeholder;
  search.placeholder = placeholder;
  search.setAttribute("aria-label", placeholder);
  search.readOnly = step?.type === "note";
  document.querySelector(".search-field").hidden = step?.type === "note";
  if (step) document.body.dataset.step = step.type;
  else delete document.body.dataset.step;
  const glyph = $("glyph");
  glyph.replaceChildren();
  if (step)
    glyph.append(
      icon({actions: "move", move: "move", rename: "pen", "tab-name": "pen", note: "note", group: "group"}[step.type]),
    );
  else if (SCOPES[scope].prefix) glyph.textContent = SCOPES[scope].prefix;
  else glyph.append(icon("search"));

  $("crumb").hidden = !step;
  if (step) {
    const origin = step.parent ? t("paletteActions") : (SCOPE_LABELS[step.origin?.scope] ?? t("paletteBack"));
    $("back").textContent = `‹ ${origin}`;
    $("crumb-title").textContent =
      step.type === "actions"
        ? step.item.label
        : step.type === "group"
          ? t("menuAddToGroup")
          : step.type === "move"
            ? step.group
              ? t("groupMoveTitle", groupName(step.group))
              : step.tabs.length === 1
                ? t("paletteMoveOneTitle", step.tabs[0].title)
                : tp("paletteMoveTabsTitle", step.tabs.length)
            : step.type === "rename"
              ? renameTitle()
              : step.type === "tab-name"
                ? t("paletteRenameTabTitle", stepTitle())
                : t("paletteNoteForTitle", stepTitle());
    if (step.archive) showNamed($("crumb-title"), t("archiveTitle", "{0}"), stepTitle());
  }
  $("scopes").hidden = !!step;
  for (const id of SCOPE_ORDER) $(`scope-${id}`).setAttribute("aria-selected", String(!step && scope === id));
  updateSourceToggles();
}

function renderMore(upTo) {
  const target = Math.min(matches.length, Math.max(upTo + 6, renderedCount + renderBatch));
  if (target <= renderedCount) return;
  const now = Date.now();
  const start = renderedCount;
  renderedCount = target;
  const rows = [];
  for (let index = start; index < target; index++) {
    const item = matches[index];
    if (!step && scope === "all" && item.group !== matches[index - 1]?.group) rows.push(groupHeader(item.group));
    rows.push(resultOption(item, index, now));
  }
  results.append(...rows);
}

function groupHeader(group) {
  const header = element("li", "group");
  header.setAttribute("role", "presentation");
  const shown = matches.filter(item => item.group === group).length;
  header.append(
    element("span", "", SCOPE_LABELS[group]),
    element(
      "span",
      "group-more",
      groupTotals[group] > shown ? t("paletteGroupMore", formatNumber(groupTotals[group])) : "",
    ),
  );
  return header;
}

function lead(item) {
  const box = element("span", "lead");
  if (item.kind === "context" || item.kind === "destination") {
    const context = item.context;
    box.append(
      element(
        "span",
        `dot ${context.windowId === windowId ? "current" : context.windowId !== null ? "open" : "saved"}`,
      ),
    );
  } else if (item.kind === "tab") {
    box.append(
      icon({saved: "saved", unloaded: "unloaded", bookmark: "bookmark", closed: "undo"}[item.source] ?? "tab"),
    );
  } else if (item.container?.iconUrl) {
    const mark = Containers.paint(element("span", "container-mark"), item.container);
    mark.setAttribute("aria-hidden", "true");
    box.append(mark);
  } else {
    box.append(icon(item.icon));
  }
  return box;
}

function markTerms(node, text) {
  const range = renderTerms.length ? SearchMatch.find(text, renderTerms[0]) : null;
  if (!range) {
    node.textContent = text;
    return;
  }
  const [start, end] = range;
  node.append(text.slice(0, start), element("mark", "", text.slice(start, end)), text.slice(end));
}

function resultOption(item, index, now) {
  const hasUrl = item.kind === "tab" && !!item.url;
  const noteExcerpt =
    (item.kind === "context" || item.kind === "destination") && item.note ? item.note.replace(/\s+/g, " ").trim() : "";
  const row = element("li", hasUrl ? "option has-url" : noteExcerpt ? "option has-note" : "option");
  row.id = `result-${index}`;
  row.dataset.kind = item.kind === "tab" ? item.source : item.kind;
  if (item.danger) row.dataset.danger = "true";
  row.setAttribute("role", "option");
  row.setAttribute("aria-selected", "false");
  // Only part of a long list may be in the DOM; tell assistive technology the full size.
  row.setAttribute("aria-setsize", String(matches.length));
  row.setAttribute("aria-posinset", String(index + 1));
  onAimedClick(
    row,
    item,
    "run",
    () => activate(index),
    () => moveHighlight(index),
  );
  row.onmousemove = () => {
    if (active !== index) moveHighlight(index);
  };
  const label = element("span", "label");
  label.title = item.label;
  markTerms(label, item.label);
  const containerMark = item.tab && Containers.mark(item.tab);
  if (containerMark) label.prepend(containerMark);
  const failed = item.tab && failedMark(item.tab);
  if (failed) label.prepend(failed);
  const partner = item.tab && splitPartnerIn(tabs, item.tab);
  if (partner) label.prepend(splitMark(partner));
  row.append(lead(item), label);
  if (hasUrl) {
    const url = element("span", "row-url");
    url.title = item.url;
    markTerms(url, item.url);
    row.append(url);
  } else if (noteExcerpt) {
    const note = element("span", "row-note");
    note.title = item.note;
    markTerms(note, noteExcerpt);
    row.append(note);
  }
  if (showTabAge && item.tab && hasTabAge(item.tab)) row.append(tabAge(item.tab, now));
  if (item.tab) {
    const speaker = audioIcon(item.tab);
    if (speaker) row.append(speaker);
    const description = [splitDescription(partner), Containers.describe(item.tab), audioDescription(item.tab)]
      .filter(Boolean)
      .join(". ");
    if (description) row.setAttribute("aria-description", description);
  }
  const keys = item.keys ?? item.shortcut;
  const meta = element("span", "meta", keys ? "" : (item.meta ?? ""));
  if (keys) meta.append(shortcutCaps(keys));
  row.append(meta);
  if (item.close && (item.kind === "tab" || item.context?.windowId !== null)) {
    const close = element("button", "close-row");
    close.type = "button";
    // Pointer shortcut. Keyboard users press Ctrl or Command+X on the highlighted option.
    close.tabIndex = -1;
    close.title = item.closeTitle || item.closeLabel;
    close.setAttribute("aria-label", t("paletteCloseLabel", [item.closeLabel, item.label]));
    close.append(icon(item.closeIcon ?? "close"));
    onAimedClick(close, item, "close", () => item.close());
    row.append(close);
  }
  return row;
}

function rowAt(index) {
  return index >= 0 ? ($(`result-${index}`) ?? null) : null;
}

function highlight(index) {
  const before = rowAt(active);
  if (before?.setAttribute) before.setAttribute("aria-selected", "false");
  active = index;
  if (active >= renderedCount - 5) renderMore(active);
  const option = rowAt(active);
  if (option) {
    option.setAttribute("aria-selected", "true");
    search.setAttribute("aria-activedescendant", option.id);
  } else {
    search.removeAttribute("aria-activedescendant");
  }
  renderPreview();
  renderHints();
  showActiveRow();
}

function moveHighlight(index) {
  const next = Math.max(0, Math.min(matches.length - 1, index));
  if (next !== active) moved = true;
  highlight(next);
}

// The preview, the footer, and the text size all change the list's height, which can cover the highlighted row.
function showActiveRow() {
  const top = results.scrollTop;
  rowAt(active)?.scrollIntoView({block: "nearest"});
  if (results.scrollTop !== top) holdMouse();
}
new ResizeObserver(showActiveRow).observe(results);

function activate(index) {
  if (!matches[index] || busy) return;
  highlight(index);
  matches[index].run();
}

// ---------- Clicks of a mouse at rest ----------
// When the palette changes under a mouse that stays still, a click right after that can be meant for what was there
// before. So for a moment, or until the mouse moves, it acts only on that. Removing a saved tab can't be undone, so ×
// waits for a move however long ago one came under the mouse.
const SEEN_AFTER = 600;
const clickTargets = new WeakMap();
let resting = null;
let mousePlace;
// Whether results have been on screen. The first ones replace nothing that a click could be meant for.
let resultsSeen = false;

// Makes `node` run an action of `item` when it is clicked. `ignored` runs for a click that was meant for something else.
function onAimedClick(node, item, action, run, ignored = () => {}) {
  const target = {
    id: `${action} ${resultKey(item)}`,
    closes: action === "close" && item.kind === "tab" ? (item.tab.windowId === null ? "saved" : "open") : null,
  };
  clickTargets.set(node, target);
  node.onclick = event => {
    event.stopPropagation();
    if (aimedAt(event, target)) run();
    else ignored();
  };
}

function holdMouse() {
  if ((!resting || resting.drawnAt === -Infinity) && !(resultsSeen && renderedCount)) {
    resultsSeen = false;
    // The first results can be clicked at once, except × on a saved tab.
    resting = {drawnAt: -Infinity};
    requestAnimationFrame(() => {
      resultsSeen = true;
    });
    return;
  }
  const target = clickTargets.get(
    [...document.querySelectorAll(".option:hover, .close-row:hover, .actions button:hover, #approvals:hover")].at(-1),
  );
  if (!resting || (performance.now() >= resting.drawnAt + SEEN_AFTER && target?.closes !== "saved")) resting = {target};
  const held = resting;
  held.drawnAt = Infinity;
  requestAnimationFrame(() => {
    held.drawnAt = performance.now();
  });
}

// Touch, the keyboard and screen readers choose a result themselves, so their clicks always count.
function aimedAt(event, {id, closes}) {
  if (!resting || event.pointerType !== "mouse" || resting.target?.id === id) return true;
  if (closes === "saved") return false;
  // Closing one open tab after another in the same place is a habit from tab strips.
  if (closes === "open" && resting.target?.closes === "open") return true;
  return event.timeStamp >= resting.drawnAt + SEEN_AFTER;
}

function releaseMouse(event) {
  // A move from before the change was drawn was not aimed at the new results.
  if (event.timeStamp >= resting?.drawnAt) resting = null;
}
// In the capture phase, so that it runs before a row's own handler, which can scroll the list.
window.addEventListener(
  "mousemove",
  event => {
    const place = `${event.screenX} ${event.screenY}`;
    if (place !== mousePlace) releaseMouse(event);
    mousePlace = place;
  },
  true,
);
window.addEventListener("wheel", releaseMouse, {capture: true, passive: true});

// ---------- Preview ----------
function badge(text, kind = "") {
  return element("span", `badge ${kind}`, text);
}

// `text` can also be the title's element.
function heading(text, badgeText, badgeKind) {
  const node = element("h2");
  node.append(typeof text === "string" ? element("span", "title", text) : text);
  if (badgeText) node.append(badge(badgeText, badgeKind));
  return node;
}

function actionButtons(item) {
  const box = element("div", "actions");
  const add = (key, label, run, {primary = false, title = "", action = key} = {}) => {
    const button = element("button", primary ? "primary" : "");
    button.title = title;
    button.type = "button";
    button.append(shortcutCaps(key), label);
    onAimedClick(button, item, action, run);
    box.append(button);
  };
  add("Enter", item.primaryLabel, () => activate(active), {primary: true});
  if (item.altLabel) add(MOD_ENTER, item.altLabel, item.alt, {title: item.altTitle});
  if (keyAction(item, CLOSE_KEY))
    add(CLOSE_KEY, item.closeLabel, item.close, {title: item.closeTitle, action: "close"});
  if (item.actions) add("Right Arrow", t("paletteAllActions"), () => startActions(item));
  return box;
}

// The tab's favicon when it is one of those site-icons.js allows, otherwise a page icon.
function siteIcon(tab) {
  const box = element("span", "tree-icon");
  box.append(icon("tab"));
  if (typeof tab.favIconUrl === "string" && SHOWN_ICON.test(tab.favIconUrl)) {
    const image = element("img");
    image.alt = "";
    image.decoding = "async";
    image.referrerPolicy = "no-referrer";
    image.onload = () => box.replaceChildren(image);
    image.onerror = () => image.remove();
    image.src = tab.favIconUrl;
  }
  return box;
}

// Three lines hold far fewer characters than this, and a note can have 10,000: laying out all of them would slow down
// every step through the results.
const CLAMPED_NOTE_LENGTH = 1000;

// A note as the sidebar shows it. Clamped, it has three lines, and its tooltip has the rest.
function notePreview(note, clamped = false) {
  const box = element("div", clamped ? "note-preview clamped" : "note-preview");
  const text = note.trimEnd();
  box.append(element("span", "note-text", clamped ? text.slice(0, CLAMPED_NOTE_LENGTH) : text));
  if (clamped) box.title = note;
  return box;
}

// One row of a preview tree, styled like the sidebar. `current` marks the tab being previewed, and
// `noteAbove` one whose note the details above the tree show in full.
function treeItem(tab, {current = false, hidden = 0, noteAbove = false} = {}) {
  const item = element("li");
  const row = element("div", current ? "tree-row current" : "tree-row");
  if (current) row.setAttribute("aria-current", "true");
  const title = element("span", "tree-title", tab.title);
  title.title = joinTexts([tab.title, otherPageTitle(tab)]);
  row.append(siteIcon(tab), title);
  const failed = failedMark(tab);
  if (failed) row.append(failed);
  const container = Containers.mark(tab);
  if (container) row.append(container);
  if (hidden) row.append(element("span", "tree-count", `+${hidden}`));
  if (tab.note && !noteAbove) row.append(notePreview(tab.note, true));
  item.append(row);
  return item;
}

// A compact outline: every top-level branch with its size, and the active branch opened one level.
function outline(list, limit = 8) {
  const ids = new Set(list.map(tab => tab.tabId));
  const children = new Map();
  for (const tab of list) {
    const parent = ids.has(tab.parentId) ? tab.parentId : null;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(tab);
  }
  const size = tab => (children.get(tab.tabId) ?? []).reduce((sum, child) => sum + 1 + size(child), 0);
  const focus = list.find(tab => tab.active);
  const byId = new Map(list.map(tab => [tab.tabId, tab]));
  let focusRoot = focus;
  while (focusRoot && ids.has(focusRoot.parentId)) focusRoot = byId.get(focusRoot.parentId);
  const roots = children.get(null) ?? [];
  const ordered = focusRoot ? [focusRoot, ...roots.filter(root => root !== focusRoot)] : roots;
  const tree = element("ul", "tree");
  let shown = 0;
  const row = (tab, hidden) => {
    shown++;
    return treeItem(tab, {current: tab.active, hidden});
  };
  for (const root of ordered) {
    if (shown >= limit) break;
    const kids = children.get(root.tabId) ?? [];
    if (root === focusRoot && kids.length) {
      const item = row(root, 0);
      const nested = element("ul");
      let listed = 0;
      for (const kid of kids.slice(0, 4)) {
        if (shown >= limit) break;
        nested.append(row(kid, size(kid)));
        listed += 1 + size(kid);
      }
      const rest = size(root) - listed;
      if (rest > 0) nested.append(element("li", "tree-more", tp("paletteMoreInBranch", rest)));
      item.append(nested);
      tree.append(item);
    } else {
      tree.append(row(root, size(root)));
    }
  }
  const nodes = [tree];
  const listedRoots = Math.min(ordered.length, tree.children.length);
  const remaining = ordered.slice(listedRoots).reduce((sum, root) => sum + 1 + size(root), 0);
  if (remaining > 0)
    nodes.push(element("p", "more", tp("paletteMoreBranches", ordered.length - listedRoots, countLabel(remaining))));
  return nodes;
}

function previewHead(infoNodes, buttons) {
  const head = element("div", "preview-head");
  const info = element("div", "preview-info");
  info.append(...infoNodes);
  head.append(info);
  if (buttons) head.append(buttons);
  return head;
}

function contextPreview(context, out, buttons) {
  const current = context.windowId === windowId;
  const used = ago(context.lastUsedAt);
  out.push(
    previewHead(
      [
        heading(
          context.name,
          current
            ? t("paletteBadgeCurrent")
            : context.windowId !== null
              ? t("paletteBadgeOpenContext")
              : t("paletteBadgeSavedContext"),
          context.windowId !== null ? "open" : "saved",
        ),
        element("p", "sub", [countLabel(context.tabs), used && t("paletteUsedAgo", used)].filter(Boolean).join(" · ")),
      ],
      buttons,
    ),
  );
  if (context.older) out.push(element("p", "sub", `${t("olderWindow")}. ${t("olderWindowDetail")}`));
  if (context.note) out.push(notePreview(context.note));
  if (!tabs.length && tabsLoad) {
    out.push(element("p", "sub", t("paletteLoadingTabs")));
    return;
  }
  const list = contextTabs(context);
  if (list.length) out.push(...outline(list));
}

function tabPreview(item, out, buttons) {
  const tab = item.tab;
  const kind = {
    bookmark: [t("paletteBadgeBookmark"), "bookmark"],
    closed: [t("paletteBadgeClosed"), ""],
    saved: [t("paletteBadgeSaved"), "saved"],
    unloaded: [t("paletteBadgeUnloaded"), ""],
    tab: [t("paletteBadgeOpen"), "open"],
  }[item.source];
  const info = [heading(item.label, ...kind)];
  if (!tab) {
    if (item.meta) info.push(element("p", "sub", item.meta));
    out.push(previewHead(info, buttons));
    return;
  }
  const pageTitle = otherPageTitle(tab);
  if (pageTitle) info.push(element("p", "sub", pageTitle));
  const siblings = treeSiblings(tab);
  const parent = siblings.find(other => other.tabId === tab.parentId);
  const kids = childrenOf(tab, siblings);
  const opened = ago(tab.openedAt);
  const viewed = !(tab.active && tab.windowId === windowId) && ago(tab.lastUsedAt);
  info.push(
    element(
      "p",
      "sub",
      joinTexts([
        tab.failed && t("tabFailed"),
        tab.contextName,
        parent && t("paletteUnder", parent.title),
        kids.length && tp("paletteChildCount", kids.length),
        splitDescription(splitPartnerIn(siblings, tab)),
        opened && t("paletteOpenedAgo", opened),
        viewed && t("paletteViewedAgo", viewed),
        tab.muted ? t("sidebarMutedAudio") : tab.audible && t("sidebarPlayingAudio"),
      ]),
    ),
  );
  out.push(previewHead(info, buttons));
  if (tab.note) out.push(notePreview(tab.note));
  const branch = parent ? [parent, ...childrenOf(parent, siblings)] : [tab, ...kids];
  if (branch.length > 1) {
    const tree = element("ul", "tree");
    const branchItem = node => treeItem(node, {current: node === tab, noteAbove: node === tab});
    const top = branchItem(branch[0]);
    const nested = element("ul");
    for (const node of branch.slice(1, 7)) nested.append(branchItem(node));
    if (branch.length > 7) nested.append(element("li", "tree-more", tp("paletteMore", branch.length - 7)));
    top.append(nested);
    tree.append(top);
    out.push(element("p", "section", t("paletteInTheTree")), tree);
  }
}

function targetList(targets) {
  const list = element("ul", "targets");
  for (const tab of targets.slice(0, 6)) list.append(element("li", "", tab.title || tab.url));
  if (targets.length > 6) list.append(element("li", "more", tp("paletteMore", targets.length - 6)));
  return list;
}

// Scrolls the tree of the preview, and nothing around it, to the row of the previewed tab.
function showCurrentRow() {
  const row = preview.querySelector(".tree .current")?.getBoundingClientRect();
  if (!row) return;
  const tree = preview.querySelector(".tree");
  const {top, bottom} = tree.getBoundingClientRect();
  tree.scrollTop += Math.min(row.top - top, Math.max(0, row.bottom - bottom));
}

// The line about a draft, for a step that uses the search field.
function draftLine() {
  const {draft} = step;
  const line = element("p", "draft");
  line.id = "draft";
  showDraftLine(line, draft, () => {
    search.value = lastValue = draft.text;
    $("draft-status").textContent = draftText(draft);
    renderPreview();
    search.focus();
    search.select();
  });
  return line;
}

function renderPreview() {
  const out = [];
  if (step?.type === "rename") {
    const context = step.context;
    out.push(heading(renameTitle()));
    out.push(
      element(
        "p",
        "sub",
        step.create
          ? t("paletteNewContextPreview")
          : step.park
            ? t("paletteParkUnnamedPreview")
            : context
              ? context.windowId === windowId
                ? t("paletteRenameCurrentPreview")
                : countLabel(context.tabs)
              : t("paletteNameWindowPreview"),
      ),
    );
    const name = search.value.trim();
    const problem = renameProblem(name);
    out.push(
      element(
        "p",
        problem ? "warning" : "sub",
        problem ||
          (step.create
            ? t("paletteCreatesContext", name)
            : step.park
              ? t("paletteParksAs", name)
              : name === context?.name
                ? t("paletteUnchanged")
                : t("paletteSavesAs", name)),
      ),
    );
    if (step.draft) out.push(draftLine());
    out.push(
      hintRow([
        ["Enter", step.park ? t("parkContext") : t("sidebarSave")],
        ["esc", ESC_CLOSES ? t("paletteCloseUnsaved") : t("paletteBack")],
      ]),
    );
    preview.replaceChildren(...out);
    return;
  }
  if (step?.type === "tab-name" && step.group) {
    const name = search.value.trim();
    const problem = tabNameProblem(name);
    out.push(
      heading(t("paletteRenameTabTitle", stepTitle())),
      element(
        "p",
        problem ? "warning" : "sub",
        problem ||
          (name === step.group.title ? t("paletteUnchanged") : t("paletteTabSavesAs", name || t("groupUnnamed"))),
      ),
      draftLine(),
      hintRow([
        ["Enter", t("sidebarSave")],
        ["esc", ESC_CLOSES ? t("paletteCloseUnsaved") : t("paletteBack")],
      ]),
    );
    preview.replaceChildren(...out);
    return;
  }
  if (step?.type === "tab-name") {
    const {tab} = step;
    // A group page's name is its page title, so there is no other title to show or go back to.
    const pageTitle = tab.group ? null : tab.pageTitle;
    const name = search.value.trim();
    const problem = tabNameProblem(name);
    out.push(
      heading(t("paletteRenameTabTitle", tab.title)),
      pageTitle && element("p", "sub", t("tabNamePageTitle", pageTitle)),
      element("p", problem ? "warning" : "sub", problem || tabNameResult(name)),
      !tab.group && element("p", "sub", t("tabNameHint")),
      draftLine(),
      hintRow([
        ["Enter", t("sidebarSave")],
        ["esc", ESC_CLOSES ? t("paletteCloseUnsaved") : t("paletteBack")],
      ]),
    );
    preview.replaceChildren(...out.filter(Boolean));
    return;
  }
  if (step?.type === "note") {
    const title = stepTitle();
    out.push(heading(step.archive ? showNamed(element("span", "title"), t("archiveTitle", "{0}"), title) : title));
    if (step.tab) out.push(element("p", "url", step.tab.url ?? ""));
    if (step.archive)
      out.push(
        element(
          "p",
          "sub",
          step.context.windowId === null ? t("archiveHint") : archiveHint(step.context.archive?.windows),
        ),
      );
    if (step.note === null) {
      out.push(element("p", "sub", t("paletteLoadingNote")));
      preview.replaceChildren(...out);
      return;
    }
    const editor = element("textarea", "note-editor");
    editor.id = "note";
    editor.maxLength = 10000;
    editor.rows = 8;
    editor.setAttribute("aria-label", t("paletteNoteFor", title));
    editor.setAttribute("aria-describedby", "draft");
    const line = element("p", "draft");
    line.id = "draft";
    editor.oninput = editDraft(editor, line, step.draft);
    const guard = editor.onkeydown;
    editor.onkeydown = event => {
      guard(event);
      if (event.isComposing || event.defaultPrevented) return;
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        commitNote(editor.value);
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        goBack();
      }
    };
    if (step.archive) editor.placeholder = t("archiveNotePlaceholder");
    out.push(editor, line);
    const escHint = ["esc", ESC_CLOSES ? t("paletteCloseUnsaved") : t("paletteBack")];
    if (step.archive) {
      const confirm = element("button", "primary");
      confirm.append(shortcutCaps(MOD_ENTER), t("archiveConfirm"));
      confirm.type = "button";
      confirm.onclick = () => commitNote(editor.value);
      const buttons = element("div", "actions");
      buttons.append(confirm, hintRow([escHint]));
      out.push(buttons);
    } else {
      out.push(hintRow([[MOD_ENTER, t("saveNote")], escHint]));
    }
    preview.replaceChildren(...out);
    editor.focus();
    return;
  }
  let item = matches[active];
  if (step?.type === "actions") {
    const chosen = item;
    item = step.item;
    if (chosen) {
      const box = element("div", "action-box");
      box.append(element("b", "", chosen.label));
      if (chosen.detail) box.append(element("span", "sub", chosen.detail));
      out.push(box);
    }
  }
  if (!item && step?.type !== "move") {
    preview.replaceChildren(element("p", "sub", t("paletteNothingToPreview")));
    return;
  }
  if (step?.type === "group") {
    out.push(element("p", "sub", t("paletteGrouping")), targetList(step.tabs));
    if (item.detail) out.push(element("p", "sub", item.detail));
    preview.replaceChildren(...out);
    return;
  }
  if (step?.type === "move" && step.group) {
    out.push(element("p", "sub", t("paletteMoving")), targetList(step.tabs));
  } else if (step?.type === "move") {
    out.push(element("p", "sub", t("paletteMoving")), targetList(step.tabs));
    const option = element("label", "option-row");
    const checkbox = element("input");
    checkbox.type = "checkbox";
    checkbox.checked = step.descendants;
    checkbox.setAttribute("aria-keyshortcuts", pageKey("descendants", IS_MAC));
    checkbox.onchange = () => {
      step.descendants = checkbox.checked;
      search.focus();
    };
    option.append(checkbox, ` ${t("includeDescendants")} `, shortcutCaps(pageKey("descendants", IS_MAC)));
    out.push(option);
  }
  if (!item) {
    preview.replaceChildren(...out);
    return;
  }
  if (step?.type === "move") out.push(element("p", "sub", t("paletteInto", item.context.name)));
  const buttons = !step || step.type === "move" ? actionButtons(item) : null;
  if (item.kind === "context" || item.kind === "destination") contextPreview(item.context, out, buttons);
  else if (item.kind === "tab") tabPreview(item, out, buttons);
  else if (item.kind === "command" || item.kind === "new-destination") {
    out.push(previewHead([heading(item.label), element("p", "sub", item.detail)], buttons));
    if (item.usesTabs) {
      const targets = item.usesTabs === "last" ? previewTargets().slice(-1) : previewTargets();
      out.push(
        element("p", "sub", selection.length ? t("paletteAppliesToSelection") : t("paletteAppliesToActive")),
        targetList(targets),
      );
    }
  }
  preview.replaceChildren(...out);
  showCurrentRow();
}

// Firefox closes its popup with Esc before the page gets the key. The Chrome build, which has no getBrowserInfo, keeps
// the hint that Esc steps back.
const ESC_CLOSES = !!browser.runtime.getBrowserInfo;

function hintRow(pairs) {
  const box = element("p", "hint-row");
  for (const [key, label] of pairs) {
    const part = element("span");
    part.append(shortcutCaps(key), ` ${label}`);
    box.append(part);
  }
  return box;
}

function renderHints() {
  const item = matches[active];
  const lower = label => label.toLocaleLowerCase(messageLanguage);
  // With nothing highlighted, Enter does nothing.
  const enterHint = item ? [["Enter", lower(item.primaryLabel)]] : [];
  const pairs =
    step?.type === "rename" || step?.type === "tab-name"
      ? [
          ["Enter", step.park ? lower(t("parkContext")) : t("hintSave")],
          ["esc", ESC_CLOSES ? t("hintClose") : t("hintBack")],
        ]
      : step?.type === "note"
        ? [
            [MOD_ENTER, step.archive ? t("archiveConfirm").toLocaleLowerCase(messageLanguage) : t("hintSave")],
            ["esc", ESC_CLOSES ? t("hintClose") : t("hintBack")],
          ]
        : step
          ? [...enterHint, ["←", t("hintBack")]]
          : [...enterHint, ...(item?.actions ? [["→", t("hintActions")]] : []), ["⇥", t("hintScope"), true]];
  const box = $("key-hints");
  box.replaceChildren(
    ...pairs.map(([key, label, optional]) => {
      // Optional hints hide while the source filters share the footer.
      const part = element("span", optional ? "optional" : "");
      part.append(shortcutCaps(key), ` ${label}`);
      return part;
    }),
  );
}

// ---------- Scopes and input ----------
function setScope(next) {
  if (step || !SCOPES[next]) return;
  scope = next;
  viewRevision++;
  active = 0;
  if (loaded) status.textContent = "";
  render();
  search.focus();
  void refreshBookmarks();
  void refreshRecentlyClosed();
}

search.oninput = () => {
  // A scope prefix typed into an empty field switches scope. Typed in its own scope, the prefix is dropped.
  if (!step && !lastValue) {
    const next = SCOPE_ORDER.find(id => SCOPES[id].prefix && search.value.startsWith(SCOPES[id].prefix));
    if (next) {
      search.value = search.value.slice(1).trimStart();
      if (next !== scope) {
        lastValue = search.value;
        setScope(next);
        return;
      }
    }
  }
  lastValue = search.value;
  if (step?.type === "rename" || step?.type === "tab-name") {
    status.textContent = "";
    step.draft?.typed(search.value);
    renderPreview();
    return;
  }
  render();
};

function textSelected() {
  return search.selectionStart !== search.selectionEnd;
}

function caretAtEnd() {
  return search.selectionStart === search.value.length && search.selectionEnd === search.value.length;
}

search.onpointerdown = () => step?.draft?.seen();
search.onkeydown = event => {
  if (event.isComposing) return;
  // Holding Enter must not also confirm what the first press opened.
  if (event.key === "Enter" && event.repeat) return event.preventDefault();
  const item = matches[active];
  const unseen = event.timeStamp < drawnAt;
  const mod = event.metaKey || event.ctrlKey;
  const plain = !event.metaKey && !event.ctrlKey && !event.altKey;
  const arrow = (IS_MAC && MAC_ARROWS[shortcutFromEvent(event)]) || event.key;
  if ((arrow === "ArrowDown" || arrow === "ArrowUp") && matches.length) {
    event.preventDefault();
    moveHighlight(active + (arrow === "ArrowDown" ? 1 : -1));
  } else if ((event.key === "PageDown" || event.key === "PageUp") && matches.length) {
    event.preventDefault();
    moveHighlight(active + (event.key === "PageDown" ? 5 : -5));
  } else if (event.key === "Enter") {
    event.preventDefault();
    if (step?.draft?.isTooEarly(event)) return;
    if (step?.type === "rename") return commitRename();
    if (step?.type === "tab-name") return commitTabName();
    if (!item || busy || unseen) return;
    if (mod) {
      if (item.altLabel) item.alt();
    } else {
      activate(active);
    }
  } else if (event.key === "ArrowRight" && plain && !event.shiftKey && !step && item?.actions && caretAtEnd()) {
    // → opens the item's actions only with the caret at the end, so it still moves the caret mid-text.
    event.preventDefault();
    startActions(item);
  } else if (
    event.key === "ArrowLeft" &&
    plain &&
    !event.shiftKey &&
    (step?.type === "actions" || step?.type === "move" || step?.type === "group") &&
    search.selectionStart === 0 &&
    search.selectionEnd === 0
  ) {
    event.preventDefault();
    goBack();
  } else if (event.key === "Tab" && !step && !mod && !event.altKey) {
    event.preventDefault();
    const index = SCOPE_ORDER.indexOf(scope);
    if (scope === "all" && !event.shiftKey && item?.group) setScope(item.group);
    else setScope(SCOPE_ORDER[(index + (event.shiftKey ? -1 : 1) + SCOPE_ORDER.length) % SCOPE_ORDER.length]);
  } else if (event.key === "Backspace" && plain && !event.shiftKey && !search.value && !step && scope !== "all") {
    event.preventDefault();
    setScope("all");
  } else if (
    event.shiftKey &&
    plain &&
    (event.key === "Backspace" ? !search.value : event.key === "Delete" && !textSelected())
  ) {
    // The older keys for CLOSE_KEY. Shift can still be down from a capital letter while Backspace corrects it, and
    // Shift+Delete cuts selected text on Windows.
    if (item?.close && !step) {
      event.preventDefault();
      // Holding the key must not go on to close the results after this one.
      if (!unseen && !event.repeat) keyAction(item, CLOSE_KEY)?.run();
    }
  } else if (event.key === "Escape") {
    if (step) {
      event.preventDefault();
      event.stopPropagation();
      goBack();
    } else if (search.value) {
      event.preventDefault();
      event.stopPropagation();
      search.value = lastValue = "";
      render();
    }
    // Otherwise the browser closes the popup.
  }
};

// Accel + A/C/V/X/Z is select all, copy, paste, cut and undo; Shift+Z is redo, and so is Ctrl+Y on Windows
// (Cmd+Y is Show All History on macOS). On macOS, text fields also use Control+letters to move the caret and edit;
// the list leaves out M, U, X and Z, which Firefox binds there.
function fieldUsesKey(event, shortcut) {
  if (event.altKey) return false;
  const key = shortcut.slice(-1);
  if (IS_MAC && event.ctrlKey && !event.metaKey) return !event.shiftKey && "ABDEFHKNOPTV".includes(key);
  const accel = IS_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  return accel && (key === "Z" || (!event.shiftKey && (IS_MAC ? "ACVX" : "ACVXY").includes(key)));
}

results.onscroll = () => {
  if (results.scrollTop + results.clientHeight >= results.scrollHeight - 200) renderMore(renderedCount);
};

window.addEventListener("focus", () => {
  if (document.activeElement !== document.body) return;
  if (step?.type === "note") $("note")?.focus();
  else search.focus();
});
// Runs an action of the highlighted result, or of the one whose → list is open. Where the key does nothing, it is kept
// from Firefox, which would bookmark the page for Ctrl+D.
function runActionKey(event, shortcut) {
  const editing = ["rename", "tab-name", "note"].includes(step?.type);
  if (shortcut === CLOSE_KEY && (editing || (textSelected() && document.activeElement === search))) return;
  event.preventDefault();
  if (event.repeat || busy || event.timeStamp < drawnAt || $("park-dialog").open) return;
  const item = step ? step.type === "actions" && step.item : matches[active];
  keyAction(item, shortcut)?.run();
}
window.addEventListener("keydown", event => {
  const shortcut = pageKeyFromEvent(event, IS_MAC);
  if (!shortcut) return;
  if (step?.type === "move" && togglesDescendants(shortcut, IS_MAC)) {
    event.preventDefault();
    if (event.repeat) return;
    step.descendants = !step.descendants;
    renderPreview();
    search.focus();
    return;
  }
  if (ACTION_KEYS.has(shortcut)) return runActionKey(event, shortcut);
  const source = SearchShortcuts.sourceFor(shortcut, searchShortcuts, IS_MAC);
  if (!source) return;
  const toggles = showsTabSources() && !$("park-dialog").open;
  // Where the key toggles nothing, keep it from Firefox (Ctrl+B is its bookmarks sidebar on Windows and Linux),
  // unless the focused text field uses it.
  if (!toggles && fieldUsesKey(event, shortcut)) return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat && toggles) $(`toggle-${source}`).click();
});
setInterval(() => {
  const now = Date.now();
  for (const badgeNode of results.querySelectorAll(".tab-age")) updateAge(badgeNode, now);
}, 60000);

for (const id of SCOPE_ORDER) $(`scope-${id}`).onclick = () => setScope(id);
$("back").onclick = () => goBack();
$("settings").onclick = () => finish(() => browser.runtime.openOptionsPage());
$("toggle-bookmarks").onclick = toggleBookmarks;
$("toggle-saved").onclick = () => toggleTabSource("saved");
$("toggle-closed").onclick = () => toggleTabSource("closed");

function clampPreviewHeight(height) {
  const panes = preview.parentElement;
  const max = panes?.clientHeight
    ? Math.min(PREVIEW_MAX_HEIGHT, Math.max(PREVIEW_MIN_HEIGHT, panes.clientHeight - 110))
    : PREVIEW_MAX_HEIGHT;
  return Math.round(Math.max(PREVIEW_MIN_HEIGHT, Math.min(max, height)));
}

function applyPreviewHeight(height) {
  if (typeof height === "number" && Number.isFinite(height)) {
    previewHeight = clampPreviewHeight(height);
    preview.style.height = `${previewHeight}px`;
    preview.dataset.resized = "true";
  } else {
    previewHeight = null;
    preview.style.height = "";
    delete preview.dataset.resized;
  }
}

function savePreviewHeight(height) {
  void browser.storage.local.set({[PREVIEW_HEIGHT_KEY]: height}).catch(() => {});
}

const previewResizer = $("preview-resizer");
let resizeDrag = null;
previewResizer.onpointerdown = event => {
  if (event.button !== undefined && event.button !== 0) return;
  event.preventDefault();
  const rect = preview.getBoundingClientRect?.();
  resizeDrag = {pointerId: event.pointerId, startY: event.clientY, startHeight: rect?.height ?? previewHeight ?? 140};
  previewResizer.dataset.dragging = "true";
  previewResizer.setPointerCapture?.(event.pointerId);
};
previewResizer.onpointermove = event => {
  if (!resizeDrag || event.pointerId !== resizeDrag.pointerId) return;
  applyPreviewHeight(resizeDrag.startHeight + (resizeDrag.startY - event.clientY));
};
const stopPreviewResize = event => {
  if (!resizeDrag || event.pointerId !== resizeDrag.pointerId) return;
  resizeDrag = null;
  delete previewResizer.dataset.dragging;
  previewResizer.releasePointerCapture?.(event.pointerId);
  if (previewHeight !== null) savePreviewHeight(previewHeight);
  search.focus();
};
previewResizer.onpointerup = stopPreviewResize;
previewResizer.onpointercancel = stopPreviewResize;
previewResizer.ondblclick = () => {
  applyPreviewHeight(null);
  savePreviewHeight(null);
  search.focus();
};

function windowName(tab) {
  return tab.contextName ?? (tab.windowId === windowId ? t("paletteCurrentWindow") : t("sidebarUnnamedWindow"));
}

async function loadTabs() {
  const list = await call("palette.tabs", {all: true, includeNotes: true, includeUnnamed: true});
  tabs = list
    .map(tab => ({...tab, contextName: windowName(tab)}))
    .sort(
      (a, b) =>
        Number(a.windowId === null) - Number(b.windowId === null) ||
        compareUses(a.lastUsedAt, b.lastUsedAt) ||
        // The current tab has the time at which the one before it was left.
        Number(b.active === true) - Number(a.active === true),
    );
}

async function initialize() {
  windowId = (await browser.windows.getCurrent()).id;
  const [
    items,
    usage,
    bookmarksEnabled,
    tabAgeShown,
    notesShown,
    foldButtonPlace,
    foldsOnClick,
    parkQuestion,
    dividersShown,
    rowDensity,
    followsMoves,
    newTabPlace,
    stored,
    shortcuts,
    keys,
    notice,
    open,
    lost,
    consent,
  ] = await Promise.all([
    call("context.list"),
    call("palette.usage").catch(() => ({})),
    SearchPreferences.load(),
    TabAgePreference.load(),
    AlwaysShowNotesPreference.load(),
    FoldButtonPreference.load(),
    ClickFoldsPreference.load(),
    ParkConfirmPreference.load(),
    TabDividersPreference.load(),
    SidebarDensityPreference.load(),
    FollowMovesPreference.load(),
    NewTabPositionPreference.load(),
    browser.storage.local.get([...Object.values(tabSourceKeys), PREVIEW_HEIGHT_KEY, BRANCH_UNDO_KEY, FIRST_RUN_KEY]),
    SearchShortcuts.load(IS_MAC),
    browser.commands.getAll().catch(() => []),
    call("palette.notice").catch(() => null),
    call("group.list").catch(() => []),
    call("container.lost").catch(() => null),
    DataConsent.status().catch(() => ({blocked: false})),
    Containers.load(),
    Drafts.ready,
  ]);
  groups = open;
  contexts = items;
  contextsLoaded = true;
  commandUsage = usage;
  includeBookmarks = bookmarksEnabled;
  showTabAge = tabAgeShown;
  alwaysShowNotes = notesShown;
  foldButton = foldButtonPlace;
  clickFolds = foldsOnClick;
  askBeforeParking = parkQuestion;
  tabDividers = dividersShown;
  density = rowDensity;
  followMoves = followsMoves;
  newTabPosition = newTabPlace;
  dataBlocked = consent.blocked;
  searchShortcuts = shortcuts;
  // The palette has no room to explain a key that opens a Firefox menu, as Settings does.
  const working = keys.filter(({shortcut}) => !opensFirefoxMenu(shortcut, IS_MAC));
  commandKeys = Object.fromEntries(working.map(({name, shortcut}) => [name, shortcut]));
  for (const [source, key] of Object.entries(tabSourceKeys)) tabSources[source] = stored[key] === true;
  branchUndoAvailable = stored[BRANCH_UNDO_KEY] !== undefined;
  // Only Firefox has getBrowserInfo, and a step of its own.
  const steps = browser.runtime.getBrowserInfo ? 5 : 4;
  const started = stored[FIRST_RUN_KEY];
  gettingStartedShown = Boolean(started && !started.hidden && started.done.length < steps);
  if (typeof stored[PREVIEW_HEIGHT_KEY] === "number") applyPreviewHeight(stored[PREVIEW_HEIGHT_KEY]);
  [sidebar] = browser.extension?.getViews?.({type: "sidebar", windowId}) ?? [];
  selection = Array.from(sidebar?.selectedTabs?.() ?? [], ({id, title, url}) => ({id, title, url}));
  loaded = true;
  status.textContent = notice
    ? notice.isArchive
      ? t("windowStillOpenArchive", notice.name)
      : `${t("windowStillOpen", notice.name)} ${t("windowStillOpenHint")}`
    : lost?.tabs
      ? tp("containersLost", lost.tabs)
      : "";
  tabsLoad = loadTabs().then(
    () => {
      tabsLoad = null;
      if (!step || step.type === "actions" || step.type === "move") renderLoaded();
    },
    error => {
      tabsLoad = null;
      status.textContent = t("paletteSourceError", [t("paletteScopeTabs"), error.message]);
    },
  );
  renderLoaded();
  search.focus();
  await Promise.all([refreshBookmarks(), refreshRecentlyClosed()]);
}

// A park that closes this window closes the palette first, so it does not cover a page's leave prompt.
browser.runtime.onMessage.addListener(message => {
  if (windowId !== undefined && message?.windowClosing === windowId) window.close();
  if (busy && message?.waitingForTabs !== undefined) status.textContent = t("waitingForTabs");
  if (message?.approvalsWaiting !== undefined) showApprovals(message.approvalsWaiting);
});
clickTargets.set($("approvals"), APPROVALS_TARGET);
$("approvals").onclick = event => {
  if (aimedAt(event, APPROVALS_TARGET)) return openApprovals();
};
browser.runtime
  .sendMessage({approvalScreen: "waiting"})
  .then(reply => showApprovals(reply?.ok ? reply.result : 0))
  .catch(() => {});

// openPalette puts the scope in the URL. The toolbar button and Open Contexts have none.
const requestedScope = location.hash.slice(1);
if (Object.hasOwn(SCOPES, requestedScope)) scope = requestedScope;
// Text can be in the field before this script runs.
if (search.value) search.oninput();
else renderChrome();
initialize().catch(error => {
  status.textContent = error.message;
  if (loaded) return;
  loaded = true;
  renderLoaded();
});
