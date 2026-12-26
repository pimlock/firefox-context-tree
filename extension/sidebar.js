"use strict";

const $ = id => document.getElementById(id);
let windowId;
let refreshTimer;
let viewRevision = 0;
let savedContextId;
// The saved tabs that parking this window would remove from its context, as {id, title}.
let savedContextDrops = [];
let savedContextOlder = false;
// {windows, windowId, drops}: what archiving does when the context has several windows, or null.
let savedContextArchive = null;
let savedContextName;
let savedContextNote = "";
let savingContext = false;
let renaming = false;
// Firefox's own sidebar header shows the name we give it with sidebarAction.setTitle.
let firefoxShowsName = false;
// Firefox refused that name, so its header does not show it.
let titleRefused = false;
// The name field is open to name this window before parking it.
let parkingUnnamed = false;
const SAVE_ICON = "m5 12 5 5 9-10";
const statusLine = createStatusLine($("status"));

// kind "done" reports what an action did and clears by itself; "notice" is an error or asks the user to act, and stays.
function showStatus(text, kind = "done") {
  $("status").textContent = text;
  statusLine.shown(kind);
}

async function call(method, params = {}) {
  const reply = await browser.runtime.sendMessage({v: 1, method, params: {windowId, ...params}});
  if (!reply.ok) throw Object.assign(new Error(replyError(reply)), {code: reply.code});
  return reply.result;
}

// A message that quotes a name the user chose. The name shrinks to an ellipsis, so the message keeps its quotes and stays on
// one line; hovering the name shows all of it. When the line is too narrow to leave a few characters of the name, the
// text before it wraps and the name, with the word before it and the text after it, gets a line of its own.
function showNamedStatus(name, message, detail = "", kind = "done") {
  const mark = "\uE000";
  const [before, after] = message(mark).split(mark);
  const lead = before.match(/\S*$/)[0];
  const part = (className, text) => Object.assign(document.createElement("span"), {className, textContent: text});
  const named = part("status-name", plainText(name));
  named.title = plainText(name);
  const end = part("status-end", "");
  end.append(part("", lead), named, part("", after));
  $("status").replaceChildren(part("", before.slice(0, before.length - lead.length)), end);
  if (detail) $("status").append(part("status-detail", detail));
  fitNamedStatus();
  statusLine.shown(kind);
}

const STATUS_NAME_MIN_EM = 5;

function fitNamedStatus() {
  const status = $("status");
  const end = status.querySelector(".status-end");
  if (!end) return;
  const [rest] = status.children;
  const [lead, named, after] = end.children;
  status.classList.toggle("status-wraps", false);
  named.style.maxWidth = "";
  const width = (element = status) => element.getBoundingClientRect().width;
  const around = width(lead) + width(after);
  const line = status.clientWidth;
  const minimum = STATUS_NAME_MIN_EM * Number.parseFloat(getComputedStyle(status).fontSize || 13);
  const oneLine = line - width(rest) - around >= minimum;
  status.classList.toggle("status-wraps", !oneLine);
  named.style.maxWidth = `${Math.max(0, Math.floor(line - around - (oneLine ? width(rest) : 0)))}px`;
}
window.addEventListener("resize", fitNamedStatus);

// What the latest action did. `closed` is set when it closed tabs, which the undo key brings back.
let lastAction = {};

// Actions that still run, and whether one ended after the latest render. Such a render shows what the sidebar did.
let runningActions = 0;
let actionToRender = false;

async function action(callback) {
  lastAction = {};
  statusLine.clear();
  runningActions++;
  try {
    try {
      await callback();
      actionToRender = true;
    } finally {
      runningActions--;
    }
    await render();
  } catch (error) {
    showStatus(error.message, "notice");
  }
}

let selectionMode = false;
let lastTree = [];
let renderedFilter;
const siteIcons = new Map();
const pinnedSiteIcons = new Map();
// Keyed row cache: tab ID -> {entry, row, preview, group, key}. Rows are rebuilt only when their key changes.
const rowCache = new Map();
const pinnedButtons = new Map();
let tabsById = new Map();
// Firefox's tab groups of this window, as group.list returns them, and the shown ones by row ID.
let tabGroups = [];
let groupsById = new Map();
let firstUnpinnedId;
let lastPinnedId;
// Visible rows in display order for keyboard navigation (see tree-nav.js).
let treeItems = [];
// The tabs the search found, without the parents that are shown only for them.
let foundTabs = new Set();
// The row that owns the tree's roving tabindex.
let focusedId;
let typeaheadBuffer = "";
let typeaheadTimer;
// When type-to-find last changed. Backspace closes no tab for a while after that, as it may still correct a typo.
let typeaheadAt = 0;
const TYPEAHEAD_PAUSE = 2000;
let orderedTabs = [];
let visibleTabs = [];
let moveTargets = [];
let requestedMove = [];
let requestedGroup;
let moveMatches = [];
let moveActive = 0;
const selection = new Set();
let selectionAnchor;
const rangeAdditions = new Set();
const expandedNotes = new Set();
const collapsedSearchNotes = new Set();
let alwaysShowNotes = false;
// The context whose note the user opened.
let openContextNote = null;
let clickFolds = false;
// The tab of the latest click, and whether it was active before the clicks that a double click is made of.
let clicked = {};
let restoreMenuFocus;
let draggedTabId;
let draggedGroupId;
let dropTargetRow;
let dropCard;
// Where the pointer last was over the list during a drag: {clientX, clientY, dataTransfer: {types}}.
let dragPoint;

function setSelectionMode(on) {
  selectionMode = on;
  if (!on) {
    selection.clear();
    selectionAnchor = undefined;
    rangeAdditions.clear();
  }
  $("select-mode").setAttribute("aria-pressed", String(on));
  $("tree").setAttribute("aria-multiselectable", String(on));
  $("select-mode").title = on ? t("sidebarStopSelecting") : t("sidebarSelectTabs");
  $("selection-actions").hidden = !on;
}

// Also called by the command palette through browser.extension.getViews().
function toggleSelectionMode() {
  setSelectionMode(!selectionMode);
  renderTree(lastTree);
}

function selectionChanged() {
  const count = selection.size;
  const hasLinks = orderedTabs.some(tab => selection.has(tab.id) && tab.url);
  $("selection-count").textContent = count ? tp("sidebarSelectedCount", count) : t("sidebarNoneSelected");
  $("copy-url-selected").disabled = !hasLinks;
  $("copy-selected").disabled = !hasLinks;
  $("close-selected").disabled = count === 0;
  $("move-selected").disabled = count === 0;
  $("group-selected").disabled = !count || orderedTabs.some(tab => selection.has(tab.id) && tab.pinned);
  $("select-visible").textContent = allVisibleSelected() ? t("sidebarDeselectVisible") : t("sidebarSelectVisible");
  $("select-visible").disabled = !hasVisibleTabs();
}

// Select tab and Deselect tab. The command palette calls this and the functions below through getViews() too.
function toggleSelected(tab) {
  setSelectionMode(true);
  toggleTab(tab.id);
}

function hasVisibleTabs() {
  return visibleTabs.length > 0;
}

function allVisibleSelected() {
  return hasVisibleTabs() && visibleTabs.every(id => selection.has(id));
}

function toggleVisibleTabs() {
  setSelectionMode(true);
  rangeAdditions.clear();
  const deselect = allVisibleSelected();
  for (const id of visibleTabs) {
    if (deselect) selection.delete(id);
    else selection.add(id);
  }
  selectionAnchor = [...selection].at(-1);
  renderTree(lastTree);
}

function toggleTab(id) {
  rangeAdditions.clear();
  if (selection.has(id)) selection.delete(id);
  else selection.add(id);
  selectionAnchor = [...selection].at(-1);
  renderTree(lastTree);
}

function selectRange(id) {
  if (!selectionMode) {
    setSelectionMode(true);
    selectionAnchor = lastTree.find(tab => tab.active)?.id;
  }
  if (!visibleTabs.includes(selectionAnchor)) {
    selectionAnchor = id;
    rangeAdditions.clear();
  }
  for (const added of rangeAdditions) selection.delete(added);
  rangeAdditions.clear();
  const start = visibleTabs.indexOf(selectionAnchor);
  const end = visibleTabs.indexOf(id);
  for (const tabId of visibleTabs.slice(Math.min(start, end), Math.max(start, end) + 1)) {
    if (!selection.has(tabId)) rangeAdditions.add(tabId);
    selection.add(tabId);
  }
  renderTree(lastTree);
}

function selectedTabs() {
  return orderedTabs.filter(tab => selection.has(tab.id));
}

async function copyTabs(tabs, markdown) {
  const count = await writeTabLinks(tabs, markdown);
  showStatus(tp("sidebarCopiedLinks", count));
}

async function closeTabs(tabs, includeDescendants = false) {
  const tabIds = tabs.map(tab => tab.id);
  const current = lastAction;
  const {closed, record} = await keepKeyboard(windowId, () =>
    call("tab.close", {tabIds, includeFoldedBranches: true, includeDescendants, record: true}),
  );
  current.closed = record;
  showStatus(tp("sidebarClosedTabs", closed));
}

// Brings back what this sidebar closed last, whatever closed elsewhere since.
async function undoClose(record) {
  const current = lastAction;
  try {
    // Without a current tab among them, Firefox shows a reopened tab only for a moment, or not at all.
    const reopened = record.tabs?.find(tab => tab.active)?.id;
    const undo = () => call("branch.undo", {record});
    reopenedRow = reopened;
    const {restored} = await (reopened ? keepKeyboard(windowId, undo, reopened) : undo());
    if (!restored) showStatus(t("sidebarAlreadyOpen"));
  } catch (error) {
    // Another press tries again.
    current.closed = record;
    throw error;
  }
}

async function unloadTabs(tabs) {
  const {unloaded, skipped} = await call("tab.unload", {tabIds: tabs.map(tab => tab.id)});
  showStatus(
    [tp("sidebarUnloadedTabs", unloaded), skipped && tp("sidebarSkippedTabs", skipped)].filter(Boolean).join(" "),
  );
}

async function reloadTabs(tabs) {
  const {reloaded} = await call("tab.reload", {tabIds: tabs.map(tab => tab.id)});
  showStatus(tp("sidebarReloadedTabs", reloaded));
}

// The menu's second step: the containers to choose from, without the one that all of `tabs` are already in.
function containerSections(run, tabs) {
  return [
    Containers.choices(tabs).map(container => ({
      id: "container",
      container,
      label: container.name,
      run: () => run(container),
    })),
  ];
}

async function reopenInContainer(tabs, container) {
  const {reopened, loading} = await call("tab.reopen-in-container", {
    tabIds: tabs.map(tab => tab.id),
    containerId: container.id,
  });
  // None when every page asked to stay, or was in the container already.
  if (reopened) {
    const detail = loading ? tp("containerTabsLoading", loading) : "";
    showNamedStatus(container.name, mark => tp("sidebarReopenedInContainer", reopened, mark), detail);
  }
}

async function muteTabs(tabs, muted) {
  const {changed} = await call("tab.mute", {tabIds: tabs.map(tab => tab.id), muted});
  showStatus(muted ? tp("sidebarMutedTabs", changed) : tp("sidebarUnmutedTabs", changed));
}

function groupRowId(group) {
  return `group:${group.id}`;
}

function groupTabs(group) {
  return orderedTabs.filter(tab => tab.groupId === group.id);
}

const groupOperations = {
  newTab: async group => {
    const last = groupTabs(group).findLast(tab => !tab.parentId);
    await call("tab.open", {url: "about:newtab", afterId: last?.id});
    if (group.collapsed) await call("group.update", {groupId: group.id, collapsed: false});
  },
  collapse: (group, collapsed) => call("group.update", {groupId: group.id, collapsed}),
  rename: group => showGroupDialog({group}),
  color: (group, color) => call("group.update", {groupId: group.id, color}),
  note: group => editGroupNote(group),
  openNoteLink: (group, url, active = true) =>
    call("tab.open", {url, active, afterId: groupTabs(group).findLast(tab => !tab.parentId)?.id}),
  move: group => showMoveDialog(groupTabs(group), false, group),
  ungroup: async group => {
    const {removed} = await call("group.ungroup", {groupId: group.id});
    showStatus(tp("sidebarUngroupedTabs", removed));
  },
  close: async group => {
    const current = lastAction;
    const {closed, record} = await keepKeyboard(windowId, () => call("group.close", {groupId: group.id, record: true}));
    current.closed = record;
    showStatus(tp("sidebarClosedTabs", closed));
  },
};

async function addToGroup(tabs, group) {
  const {added} = await call("group.add", {groupId: group.id, tabIds: tabs.map(tab => tab.id)});
  showNamedStatus(groupName(group), mark => tp("sidebarGroupedTabs", added, mark));
}

async function removeFromGroup(tabs) {
  const {removed} = await call("group.remove", {
    tabIds: tabs.filter(tab => tab.groupId).map(tab => tab.id),
  });
  showStatus(tp("sidebarUngroupedTabs", removed));
}

// Names a new group of `tabs`, or renames `group`.
let groupRequest;
// Only a group that exists can be found again, so the name of a new one is no draft.
let groupDraft;
function showGroupDialog({tabs, group}) {
  groupRequest = {tabIds: tabs?.map(tab => tab.id), group};
  $("group-title").textContent = group ? t("groupRenameTitle") : t("groupNewTitle");
  $("save-group").textContent = group ? t("sidebarSave") : t("groupCreate");
  groupDraft = group ? openDraft(`name:group:${group.id}`, group.title) : null;
  $("group-draft").hidden = true;
  $("group-name").value = "";
  $("group-name").onkeydown = null;
  $("group-name").oninput = groupDraft && editDraft($("group-name"), $("group-draft"), groupDraft);
  $("group-status").textContent = "";
  $("group-dialog").showModal();
  $("group-name").focus();
  $("group-name").select();
}

$("cancel-group").onclick = () => {
  groupDraft?.cancel();
  $("group-dialog").close();
};
$("group-form").onsubmit = async event => {
  event.preventDefault();
  const button = $("save-group");
  if (button.disabled) return;
  button.disabled = true;
  $("group-status").textContent = "";
  const title = $("group-name").value.trim();
  const {tabIds, group} = groupRequest;
  try {
    const result = group
      ? await groupDraft.saving(() => call("group.update", {groupId: group.id, title}))
      : await call("group.create", {tabIds, title});
    $("group-dialog").close();
    await action(async () => {
      if (!group) showNamedStatus(groupName(result), mark => tp("sidebarGroupedTabs", result.added, mark));
    });
  } catch (error) {
    $("group-status").textContent = error.message;
  } finally {
    button.disabled = false;
  }
};

// With `group`, the tabs are the whole group, which stays one.
function showMoveDialog(tabs, includeDescendants = false, group = undefined) {
  if (!tabs.length) return;
  requestedGroup = group;
  $("move-children-option").hidden = !!group;
  requestedMove = tabs.map(tab => tab.id);
  $("move-search").value = "";
  $("move-children").checked = includeDescendants;
  showMoveTitle();
  renderMoveDestinations();
  $("move-dialog").showModal();
  $("move-search").focus();
}

function showMoveTitle() {
  $("move-title").textContent = requestedGroup
    ? t("groupMoveTitle", groupName(requestedGroup))
    : $("move-children").checked
      ? tp("sidebarMoveBranchesTitle", requestedMove.length)
      : tp("sidebarMoveTabsTitle", requestedMove.length);
}

// The typed text as a new destination, when it is a valid name no context uses yet.
function newMoveContext() {
  const name = $("move-search").value.trim();
  if (!name || name.length > 80) return [];
  const taken = [savedContextName ?? "", ...moveTargets.map(context => context.name)].some(
    other => other.toLowerCase() === name.toLowerCase(),
  );
  return taken ? [] : [{newName: name, name}];
}

function renderMoveDestinations() {
  const items = moveTargets.map(context => ({
    context,
    label: context.name,
    haystack: `${context.name} ${context.note ?? ""}`.toLowerCase(),
  }));
  moveMatches = [
    ...SearchMatch.filter(items, $("move-search").value, true).map(item => item.context),
    ...newMoveContext(),
  ];
  $("move-context").replaceChildren(
    ...moveMatches.map((context, index) => {
      const option = document.createElement("li");
      option.id = `move-option-${index}`;
      option.setAttribute("role", "option");
      const label = context.newName ? t("paletteMoveToNewContext", context.newName) : context.name;
      option.setAttribute("title", label);
      const name = document.createElement("span");
      name.className = "move-name";
      name.textContent = label;
      const meta = document.createElement("span");
      meta.className = "move-meta";
      meta.textContent = context.newName
        ? t("paletteMoveToNewContextDetail")
        : context.windowId !== null
          ? tp("paletteTabCount", context.tabs)
          : tp("paletteSavedTabs", context.tabs);
      if (context.newName) {
        option.className = "move-new";
        option.append(name, meta);
      } else {
        const dot = document.createElement("span");
        dot.className = `move-dot ${context.windowId !== null ? "open" : "saved"}`;
        dot.setAttribute("aria-hidden", "true");
        const noteExcerpt = context.note ? context.note.replace(/\s+/g, " ").trim() : "";
        if (noteExcerpt) {
          option.className = "has-note";
          const note = document.createElement("span");
          note.className = "move-note";
          note.textContent = noteExcerpt;
          note.setAttribute("title", context.note);
          option.append(dot, name, meta, note);
        } else {
          option.append(dot, name, meta);
        }
      }
      option.onclick = () => {
        highlightMove(index);
        commitMove();
      };
      return option;
    }),
  );
  $("move-empty").hidden = moveMatches.length > 0;
  $("move-empty").textContent = $("move-search").value.trim()
    ? t("paletteNoDestinations")
    : t("paletteTypeContextName");
  $("move-submit").disabled = !moveMatches.length;
  highlightMove(0);
}

function highlightMove(index) {
  moveActive = index;
  const options = $("move-context").children;
  for (let i = 0; i < options.length; i++) options[i].setAttribute("aria-selected", String(i === index));
  if (options[index]) {
    $("move-search").setAttribute("aria-activedescendant", options[index].id);
    options[index].scrollIntoView({block: "nearest"});
  } else {
    $("move-search").removeAttribute("aria-activedescendant");
  }
}

function commitMove() {
  const context = moveMatches[moveActive];
  if (!context) return;
  const params = {
    ...(context.newName ? {newContextName: context.newName} : {contextId: context.id}),
    ...(requestedGroup
      ? {groupId: requestedGroup.id}
      : {tabIds: requestedMove, includeDescendants: $("move-children").checked}),
  };
  const method = requestedGroup ? "group.move" : "tab.move";
  $("move-dialog").close();
  action(async () => {
    const {moved} = await call(method, params);
    if (context.name) showNamedStatus(context.name, mark => tp("sidebarMovedTabs", moved, mark));
    else showStatus(tp("sidebarMovedTabsUnnamed", moved));
  });
}

const isMac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform ?? "");
function renderKeyCaps(container, keys) {
  if (!container || typeof document.createElement !== "function") return;
  container.replaceChildren(
    ...keys.map(symbol => {
      const cap = document.createElement("kbd");
      cap.className = "key";
      cap.textContent = symbol;
      return cap;
    }),
  );
}
const keySymbols = shortcut => shortcutKeys(shortcut, isMac).map(key => key.symbol);
renderKeyCaps($("move-children-key"), keySymbols(pageKey("descendants", isMac)));
$("move-children").setAttribute("aria-keyshortcuts", pageKey("descendants", isMac));
$("move-children").onchange = showMoveTitle;
$("move-search").oninput = renderMoveDestinations;
$("move-context").onmousedown = event => event.preventDefault();
$("move-search").onkeydown = event => {
  if (event.isComposing) return;
  if ((event.key === "ArrowDown" || event.key === "ArrowUp") && moveMatches.length) {
    event.preventDefault();
    const delta = event.key === "ArrowDown" ? 1 : -1;
    highlightMove(Math.max(0, Math.min(moveMatches.length - 1, moveActive + delta)));
  } else if (event.key === "Enter") {
    event.preventDefault();
    // Holding Enter must not also confirm what the first press opened.
    if (!event.repeat) commitMove();
  } else if (event.key === "Escape") {
    event.preventDefault();
    $("move-dialog").close();
  }
};
$("move-dialog").onkeydown = event => {
  if (togglesDescendants(shortcutFromEvent(event), isMac)) {
    event.preventDefault();
    if (!event.repeat && !requestedGroup) {
      $("move-children").checked = !$("move-children").checked;
      showMoveTitle();
    }
  }
};
$("cancel-move").onclick = () => $("move-dialog").close();
$("move-form").onsubmit = event => {
  event.preventDefault();
  commitMove();
};

let noteTarget;
let noteDraft;

function showNoteDialog(target, title, id, note) {
  noteTarget = target;
  noteDraft = openDraft(`note:${target.type}:${id}`, note);
  $("note-title").textContent = title;
  const input = $("tab-note");
  input.oninput = editDraft(input, $("note-draft"), noteDraft);
  $("note-status").textContent = "";
  $("note-dialog").showModal();
  input.focus();
}

function editNote(tab) {
  showNoteDialog({type: "tab", tabId: tab.id}, t("tabNote"), tab.id, tab.note ?? "");
}

function editContextNote() {
  if (!savedContextId) return;
  const target = {type: "context", contextId: savedContextId};
  showNoteDialog(target, t("contextNote"), savedContextId, savedContextNote);
}

function editGroupNote(group) {
  showNoteDialog({type: "group", groupId: group.id}, t("groupNoteTitle"), group.id, group.note);
}

renderKeyCaps($("save-note-key"), keySymbols(isMac ? "Meta+Enter" : "Control+Enter"));
$("cancel-note").onclick = () => {
  noteDraft.cancel();
  $("note-dialog").close();
};
$("note-dialog").oncancel = event => {
  if ($("save-note").disabled) event.preventDefault();
};
$("note-form").onsubmit = event => {
  event.preventDefault();
  saveNote();
};
$("note-form").onkeydown = event => {
  if (event.isComposing || event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
  event.preventDefault();
  saveNote();
};

async function saveNote() {
  const button = $("save-note");
  if (button.disabled) return;
  button.disabled = $("cancel-note").disabled = true;
  const dialog = $("note-dialog");
  $("note-status").textContent = "";
  try {
    const isContext = noteTarget?.type === "context";
    const isGroup = noteTarget?.type === "group";
    const {type, ...target} = noteTarget;
    await noteDraft.saving(() => call(`${type}.note.set`, {...target, note: $("tab-note").value}));
    dialog.close();
    await action(async () => {
      showStatus(
        isContext ? t("sidebarContextNoteSaved") : isGroup ? t("sidebarGroupNoteSaved") : t("sidebarNoteSaved"),
      );
    });
  } catch (error) {
    $("note-status").textContent = error.message;
  } finally {
    button.disabled = $("cancel-note").disabled = false;
  }
}

// Asks for the note and archives this window's context, which closes the window.
let archiveDraft;
function showArchiveDialog() {
  showNamed($("archive-title"), t("archiveTitle", "{0}"), savedContextName);
  archiveDraft = openDraft(`archive:context:${savedContextId}`, savedContextNote);
  $("archive-note").oninput = editDraft($("archive-note"), $("archive-draft"), archiveDraft);
  const {windowId: from, drops} = archivePlan();
  $("archive-hint").textContent = archiveHint(savedContextArchive?.windows);
  showParkLoss($("archive-loss"), drops, savedContextOlder && !savedContextArchive, () =>
    openMissingTabs($("archive-dialog"), from),
  );
  $("archive-dialog").showModal();
  $("archive-note").focus();
}

function archivePlan() {
  return savedContextArchive ?? {windowId, drops: savedContextDrops};
}

async function archiveThisContext() {
  if (savingContext) return;
  const params = {contextId: savedContextId, note: $("archive-note").value, ...parkLossParams(archivePlan().drops)};
  let isStale = false;
  $("archive-dialog").close();
  savingContext = true;
  updateSaveButtons();
  await action(async () => {
    try {
      await archiveDraft.saving(() => call("context.archive", params));
    } catch (error) {
      isStale = error.code === "savedTabsNotOpen";
      throw error;
    }
  });
  savingContext = false;
  updateSaveButtons();
  if (isStale && (await refreshDrops(archivePlan))) showArchiveDialog();
}

// Closes the question and opens the saved tabs in this window.
function openMissingTabs(dialog, from = windowId) {
  dialog.close("");
  return action(async () => {
    const {opened} = await call("context.open-missing", {windowId: from});
    showStatus(tp("openedMissingTabs", opened));
  });
}

// The background found more saved tabs to lose than this page knew. Returns whether it knows them now.
async function refreshDrops(plan = () => ({drops: savedContextDrops})) {
  const contexts = await call("context.list").catch(() => []);
  const current = contexts.find(context => context.windowId === windowId);
  savedContextDrops = current?.drops ?? [];
  savedContextArchive = current?.archive ?? null;
  const isKnown = plan().drops.length > 0;
  if (isKnown) statusLine.clear();
  return isKnown;
}

renderKeyCaps($("archive-key"), keySymbols(isMac ? "Meta+Enter" : "Control+Enter"));
$("cancel-archive").onclick = () => {
  archiveDraft.cancel();
  $("archive-dialog").close();
};
$("archive-form").onsubmit = event => {
  event.preventDefault();
  void archiveThisContext();
};
$("archive-form").onkeydown = event => {
  if (event.isComposing || event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
  event.preventDefault();
  void archiveThisContext();
};

let nameTarget;
// The field's value when the dialog opened.
let nameTabValue = "";
let tabNameDraft;

function editTabName(tab) {
  nameTarget = tab;
  const input = $("tab-name");
  nameTabValue = tab.title;
  tabNameDraft = openDraft(`name:tab:${tab.id}`, tab.label ?? "", tab.title);
  input.oninput = editDraft(input, $("tab-name-draft"), tabNameDraft, () => input.select());
  // A group page's name is its page title, so there is no other title to show or go back to.
  const pageTitle = tab.group ? null : tab.pageTitle;
  $("tab-name-page").textContent = pageTitle ? t("tabNamePageTitle", pageTitle) : "";
  $("tab-name-page").title = pageTitle ?? "";
  $("tab-name-page").hidden = !pageTitle;
  $("tab-name-hint").textContent = tab.group ? "" : t("tabNameHint");
  $("tab-name-hint").hidden = tab.group === true;
  $("clear-tab-name").hidden = !tab.label || tab.group === true;
  $("tab-name-status").textContent = "";
  $("tab-name-dialog").showModal();
  input.focus();
  input.select();
}

async function saveTabName(name) {
  const buttons = [$("save-tab-name"), $("cancel-tab-name"), $("clear-tab-name")];
  if (buttons[0].disabled) return;
  for (const button of buttons) button.disabled = true;
  $("tab-name-status").textContent = "";
  try {
    const tab = nameTarget;
    const before = tab.label || (tab.group ? tab.pageTitle : null);
    const unchanged = name === nameTabValue && !groupPageOutdated(tab);
    const named = unchanged
      ? before
      : (await tabNameDraft.saving(() => call("tab.name.set", {tabId: tab.id, name})))?.name || null;
    $("tab-name-dialog").close();
    await action(async () => {
      // A tab that keeps the name it had, or keeps having none, has nothing to report, unless its page caught up.
      if (named === before && !groupPageOutdated(tab)) return;
      if (named) showNamedStatus(named, mark => t("sidebarTabNamed", mark));
      else
        showStatus(showsUrlUnnamed(tabsById.get(tab.id) ?? tab) ? t("sidebarTabShowsUrl") : t("sidebarTabNameCleared"));
    });
  } catch (error) {
    $("tab-name-status").textContent = error.message;
  } finally {
    for (const button of buttons) button.disabled = false;
  }
}

$("cancel-tab-name").onclick = () => {
  tabNameDraft.cancel();
  $("tab-name-dialog").close();
};
$("clear-tab-name").onclick = () => saveTabName("");
$("tab-name-dialog").oncancel = event => {
  if ($("save-tab-name").disabled) event.preventDefault();
};
$("tab-name-form").onsubmit = event => {
  event.preventDefault();
  return saveTabName($("tab-name").value);
};

function closeTabMenu(restoreFocus = false) {
  const menu = $("tab-menu");
  menu.hidden = true;
  if (restoreFocus) restoreMenuFocus?.();
  restoreMenuFocus = undefined;
}

// Whether the row is in the list, not in a collapsed branch or left out by the search. `id` is a tab's, or a group's
// row ID, here and in noteShown.
function rowVisible(id) {
  return treeItems.some(item => item.id === id);
}

function noteShown(id) {
  return rowVisible(id) && rowCache.get(id)?.preview?.hidden === false;
}

// While every note shows: whether this row's long note shows in full (true) or only its first lines (false). Undefined
// for a note that fits, and for a row that the tree does not show now. `id` is a tab's, or a group's row ID. The command
// palette calls this and toggleNote too.
function fullNote(id) {
  const more = rowVisible(id) && rowCache.get(id)?.more;
  return more && !more.hidden ? more.getAttribute("aria-expanded") === "true" : undefined;
}

function toggleNote(tab) {
  if (fullNote(tab.id) ?? noteShown(tab.id)) {
    expandedNotes.delete(tab.id);
    if (renderedFilter) collapsedSearchNotes.add(tab.id);
  } else {
    expandedNotes.add(tab.id);
    collapsedSearchNotes.delete(tab.id);
  }
  renderTree(lastTree);
  if (alwaysShowNotes) rowCache.get(tab.id)?.row.scrollIntoView({block: "nearest"});
}

// Shows the control only on notes that have more than the lines shown. Reads every size before it writes, for one layout.
function updateNoteButtons() {
  if (!alwaysShowNotes) return;
  const notes = [...rowCache.values()].filter(({more}) => more);
  // The control of an expanded note is a line high, to compare with. It goes again when the note is short.
  for (const {more, preview} of notes) if (!preview.classList.contains("clamped")) more.hidden = false;
  const long = notes.map(({more, preview}) => {
    const text = preview.firstChild;
    // Rows in a folded branch have no size. They are measured when they show.
    if (!text.clientHeight) return null;
    return preview.classList.contains("clamped")
      ? text.scrollHeight > text.clientHeight + 1
      : text.clientHeight > 3.5 * more.clientHeight;
  });
  notes.forEach(({more}, index) => {
    if (long[index] !== null && more.hidden === long[index]) more.hidden = !long[index];
  });
}

function contextNoteShown() {
  return Boolean(savedContextId && savedContextNote) && (alwaysShowNotes || openContextNote === savedContextId);
}

// Also called by the command palette, like contextNoteShown.
function toggleContextNote() {
  openContextNote = contextNoteShown() ? null : savedContextId;
  updateContextNote();
}

// Opened from a tab's note, a page goes under that tab, like a link opened from the tab's own page.
function openTabNoteLink(tab, url, active = true) {
  return call("tab.open", {url, active, parentId: tab.id});
}

function openContextNoteLink(url, active = true) {
  return call("tab.open", {url, active});
}

function noteLinkSections(urls, open) {
  return [urls.map(url => ({id: "note-link", icon: "open", label: url, run: () => open(url)}))];
}

function noteLinkItem(urls, one, several, open) {
  if (!urls.length) return [];
  const item = {id: "note-link", icon: "open"};
  return urls.length === 1
    ? [{...item, label: one, run: () => open(urls[0])}]
    : [{...item, label: several, submenu: () => noteLinkSections(urls, open)}];
}

// Follows a clicked link of a note, and tells whether there was one. Firefox would load it in the sidebar itself.
function followNoteLink(event) {
  const link = event.target.closest?.(".note-link");
  if (!link || event.button > 1) return false;
  event.preventDefault();
  const url = link.getAttribute("href");
  const active = !(event.button === 1 || event.metaKey || event.ctrlKey);
  const entry = rowEntry(link);
  const group = entry && groupsById.get(entry.dataset.groupId);
  const tab = entry && tabsById.get(entry.dataset.tabId);
  void action(() => {
    if (group) return groupOperations.openNoteLink(group, url, active);
    return tab ? openTabNoteLink(tab, url, active) : openContextNoteLink(url, active);
  });
  return true;
}

// Gives the actions of a row's menu the keys that run them from the tree. `closeId` is the action that treeCloseKey runs.
function withKeys(sections, closeId) {
  return sections.map(items =>
    items.map(item => ({...item, key: item.id === closeId ? treeCloseKey(isMac) : pageKey(item.id, isMac)})),
  );
}

function openTabMenu(event, tab, anchor, restoreFocus = () => focusRow(tab.id)) {
  showMenu(event, tabMenuSections(tab), anchor, restoreFocus);
}

function tabMenuSections(tab) {
  const tabs = selection.has(tab.id) ? orderedTabs.filter(item => selection.has(item.id)) : [tab];
  const multiple = tabs.length > 1;
  const isBranch = orderedTabs.some(item => item.parentId === tab.id);
  const sections = sidebarTabMenuSections(
    {
      tab,
      tabs,
      multiple,
      isBranch,
      noteShown: noteShown(tab.id),
      alwaysShowNotes,
      fullNote: fullNote(tab.id),
      selected: selection.has(tab.id),
      groups: tabGroups.filter(group => tabs.some(item => item.groupId !== group.id)),
      containers: Containers.any(),
    },
    {
      newTabBelow: target => call("tab.open", {url: "about:newtab", afterId: target.id}),
      newChildTab: target => call("tab.open", {url: "about:newtab", parentId: target.id}),
      newTabInContainer: target =>
        containerSections(container =>
          call("tab.open", {url: "about:newtab", afterId: target.id, containerId: container.id}),
        ),
      reopenInContainer: target =>
        containerSections(container => reopenInContainer(target, container), target.filter(opensInContainer)),
      reload: target => reloadTabs(target),
      mute: (target, muted) => muteTabs(target, muted),
      pin: (target, pinned) => call("tab.pin", {tabId: target.id, pinned}),
      unload: target => unloadTabs(target),
      duplicate: target => call("tab.duplicate", {tabIds: target.map(item => item.id)}),
      note: target => editNote(target),
      rename: target => editTabName(target),
      toggleNote: target => toggleNote(target),
      openNoteLink: (target, url) => openTabNoteLink(target, url),
      chooseNoteLink: (target, urls) => noteLinkSections(urls, url => openTabNoteLink(target, url)),
      move: (target, includeDescendants) => showMoveDialog(target, includeDescendants),
      newGroup: target => showGroupDialog({tabs: target}),
      chooseGroup: (target, groups) => [
        groups.map(group => ({
          id: "group",
          color: group.color,
          label: groupName(group),
          enabled: true,
          run: () => addToGroup(target, group),
        })),
      ],
      removeFromGroup: target => removeFromGroup(target),
      copy: (target, markdown) => copyTabs(target, markdown),
      toggleSelected: target => toggleSelected(target),
      close: target => closeTabs(target),
      closeBranch: target => closeTabs([target], true),
      reopenClosedTab: () => call("tab.closed.restore", {latest: true}),
    },
  );
  // From the tree, the close key closes this tab only, or its branch when folded, also in a selection.
  return withKeys(sections, multiple ? null : isBranch && tab.folded ? "close-branch" : "close");
}

// The menu of the space around the tabs: actions for the window instead of one tab.
function openWindowMenu(event) {
  // The same as pressing that button of the header.
  const button = (id, icon, label) => ({
    id,
    icon,
    label,
    enabled: !$(id).disabled,
    run: () => $(id).onclick(),
  });
  const newTab = params => call("tab.open", {url: "about:newtab", ...params});
  const sections = [
    [
      {id: "new-tab", icon: "plus", label: t("commandNewTab"), run: () => newTab()},
      ...(Containers.any()
        ? [
            {
              id: "new-tab-in-container",
              icon: "container",
              label: t("menuNewTabInContainer"),
              submenu: () => containerSections(container => newTab({containerId: container.id})),
            },
          ]
        : []),
    ],
    [
      {
        id: "reopen-closed-tab",
        icon: "undo",
        label: t("menuReopenClosedTab"),
        run: () => call("tab.closed.restore", {latest: true}),
      },
      button("select-mode", "select", selectionMode ? t("sidebarStopSelecting") : t("sidebarSelectTabs")),
    ],
    [
      button("rename", "pen", savedContextName ? t("sidebarRenameContext") : t("sidebarNamePlaceholder")),
      ...(savedContextId
        ? [
            {
              id: "edit-context-note",
              icon: "note",
              label: savedContextNote ? t("sidebarEditContextNote") : t("sidebarAddContextNote"),
              enabled: !$("context-note").disabled,
              run: () => editContextNote(),
            },
          ]
        : []),
      ...(savedContextNote && !alwaysShowNotes
        ? [
            {
              id: "toggle-context-note",
              icon: "note",
              label: contextNoteShown() ? t("sidebarHideContextNote") : t("sidebarShowContextNote"),
              run: () => toggleContextNote(),
            },
          ]
        : []),
      ...noteLinkItem(
        noteUrls(savedContextNote),
        t("contextNoteOpenLink"),
        t("contextNoteChooseLink"),
        openContextNoteLink,
      ),
      button("park", "park", t("parkContext")),
      ...(savedContextId
        ? [
            {
              id: "archive",
              icon: "archive",
              label: t("archiveMenu"),
              enabled: !savingContext,
              run: () => showArchiveDialog(),
            },
          ]
        : []),
    ],
  ];
  showMenu(event, sections, $("new-tab"), () => $("new-tab").focus());
}

function openGroupMenu(event, group, anchor) {
  showMenu(event, groupMenuSections(group), anchor, () => focusRow(groupRowId(group)));
}

function groupMenuSections(group) {
  const id = groupRowId(group);
  const sections = groupActionSections(group, groupTabs(group).length, groupOperations).map(items =>
    items.map(item => (item.id === "group-color" ? {...item, colors: group} : item)),
  );
  if (group.note && !alwaysShowNotes) {
    sections[1].push({
      id: "toggle-note",
      icon: "note",
      label: noteShown(id) ? t("hideNote") : t("showNote"),
      run: () => toggleNote({id}),
    });
  }
  const full = fullNote(id);
  if (full !== undefined) {
    sections[1].push({
      id: "full-note",
      icon: "note",
      label: full ? t("showLessOfNote") : t("showFullNote"),
      run: () => toggleNote({id}),
    });
  }
  sections[1].push(
    ...noteLinkItem(noteUrls(group.note), t("noteOpenLink"), t("noteChooseLink"), url =>
      groupOperations.openNoteLink(group, url),
    ),
  );
  return withKeys(sections, "close-group");
}

// The group's colors as one line of the menu.
function colorSwatches(group) {
  const line = document.createElement("div");
  line.className = "menu-colors";
  line.setAttribute("role", "group");
  line.setAttribute("aria-label", t("groupColor"));
  line.append(
    ...[...groupColors()].map(([color, label]) => {
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("role", "menuitemradio");
      button.setAttribute("aria-checked", String(group.color === color));
      button.setAttribute("aria-label", label);
      button.title = label;
      button.dataset.groupColor = color;
      button.onclick = () => {
        closeTabMenu(true);
        return action(() => groupOperations.color(group, color));
      };
      return button;
    }),
  );
  return line;
}

// Items are {id, icon, label, run, enabled, key}. `submenu` returns the sections that replace the menu's, `colors` is a
// group whose color the item picks, and `color` and `container` mark an item that stands for a group or a container.
function showMenu(event, sections, anchor, restoreFocus) {
  event.preventDefault();
  const menu = $("tab-menu");
  restoreMenuFocus = restoreFocus;
  menu.replaceChildren(
    ...sections.flatMap((items, index) => [
      ...(index ? [document.createElement("hr")] : []),
      ...items.map(({id, icon, label, run, enabled = true, submenu, colors, color, container, danger, key}) => {
        if (colors) return colorSwatches(colors);
        const button = document.createElement("button");
        button.type = "button";
        button.setAttribute("role", "menuitem");
        if (icon) button.dataset.icon = icon;
        if (color) button.dataset.groupColor = color;
        if (container) {
          button.dataset.icon = "container-choice";
          Containers.paint(button, container);
        }
        if (submenu) button.setAttribute("aria-haspopup", "menu");
        if (danger || id === "close" || id === "close-branch") button.dataset.danger = "true";
        button.textContent = label;
        if (key) {
          button.dataset.keys = shortcutText(key, isMac);
          button.setAttribute("aria-keyshortcuts", key);
        }
        button.disabled = !enabled;
        button.onclick = () => {
          if (submenu) {
            const {left, top} = menu.style;
            const at = {clientX: Number.parseFloat(left), clientY: Number.parseFloat(top), preventDefault() {}};
            showMenu(at, submenu(), anchor, restoreFocus);
            return undefined;
          }
          closeTabMenu(true);
          return action(run);
        };
        return button;
      }),
    ]),
  );
  menu.hidden = false;
  menu.style.maxHeight = "";
  // The keys give way when one of them wraps a label onto another line. Without them the menu can be narrower, so other
  // labels can get taller, and the total height tells nothing.
  const heights = () => [...menu.querySelectorAll("button")].map(button => button.offsetHeight);
  delete menu.dataset.hideKeys;
  const shown = heights();
  menu.dataset.hideKeys = "true";
  const without = heights();
  if (!shown.some((height, index) => height > without[index])) delete menu.dataset.hideKeys;
  // Firefox leaves no room for the scrollbar of overflow: auto, which would cut off the longest label.
  menu.style.overflowY = menu.scrollHeight > window.innerHeight - 6 ? "scroll" : "";
  const rect = anchor.getBoundingClientRect();
  // The ContextMenu key and Shift+F10 report no pointer position; anchor the menu below the row.
  const fromKeyboard = !(event.clientX || event.clientY);
  const {left, top, maxHeight} = TreeNav.menuPosition({
    x: fromKeyboard ? rect.left + 24 : event.clientX,
    y: fromKeyboard ? rect.bottom : event.clientY,
    flipTop: fromKeyboard ? rect.top : event.clientY,
    width: menu.offsetWidth,
    height: menu.scrollHeight,
    viewportWidth: document.documentElement.clientWidth || window.innerWidth,
    viewportHeight: window.innerHeight,
  });
  menu.style.left = left + "px";
  menu.style.top = top + "px";
  if (maxHeight !== null) menu.style.maxHeight = maxHeight + "px";
  menu.querySelector("button:not(:disabled)")?.focus();
}

$("tab-menu").onkeydown = event => {
  if (event.key === "Escape" || event.key === "Tab") {
    closeTabMenu(true);
    if (event.key === "Escape") event.preventDefault();
    return;
  }
  const pressed = pageKeyFromEvent(event, isMac);
  const keyed = pressed && $("tab-menu").querySelector(`[aria-keyshortcuts="${pressed}"]`);
  if (keyed) {
    event.preventDefault();
    if (!event.repeat && !keyed.disabled) keyed.onclick();
    return;
  }
  const focused = document.activeElement;
  const swatches = focused?.parentElement?.className === "menu-colors" ? [...focused.parentElement.children] : [];
  if (swatches.length && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
    const back = (event.key === "ArrowLeft") !== (getComputedStyle(focused).direction === "rtl");
    swatches[(swatches.indexOf(focused) + (back ? -1 : 1) + swatches.length) % swatches.length].focus();
    event.preventDefault();
    return;
  }
  if (event.key === "ArrowRight" && focused?.getAttribute?.("aria-haspopup") === "menu") {
    focused.onclick();
    event.preventDefault();
    return;
  }
  // The colors are one stop for the up and down keys.
  const items = [...$("tab-menu").querySelectorAll("button:not(:disabled)")].filter(
    item => item === focused || !swatches.includes(item),
  );
  const colors = items.filter(item => item !== focused && item.getAttribute("role") === "menuitemradio");
  const stop = colors.find(item => item.getAttribute("aria-checked") === "true") ?? colors[0];
  for (const item of colors) if (item !== stop) items.splice(items.indexOf(item), 1);
  if (!items.length) return;
  const index = items.indexOf(focused);
  const next = {
    ArrowDown: (index + 1) % items.length,
    ArrowUp: (index - 1 + items.length) % items.length,
    Home: 0,
    End: items.length - 1,
  }[event.key];
  if (next === undefined) return;
  items[next].focus();
  event.preventDefault();
};
document.addEventListener("pointerdown", event => {
  touchList();
  if (!$("tab-menu").contains(event.target)) closeTabMenu();
});
window.addEventListener("resize", () => closeTabMenu());
document.addEventListener(
  "scroll",
  event => {
    if (!$("tab-menu").contains(event.target)) closeTabMenu();
  },
  true,
);

$("select-mode").onclick = toggleSelectionMode;
$("select-visible").onclick = toggleVisibleTabs;
$("copy-url-selected").onclick = () => action(() => copyTabs(selectedTabs(), false));
$("copy-selected").onclick = () => action(() => copyTabs(selectedTabs(), true));
$("close-selected").onclick = () => action(() => closeTabs(selectedTabs()));
$("group-selected").onclick = () => showGroupDialog({tabs: selectedTabs()});
$("move-selected").onclick = () => showMoveDialog(selectedTabs());
$("new-tab").onclick = () => action(() => call("tab.open", {url: "about:newtab"}));

function siteIcon(tab, cache = siteIcons) {
  let hostname = "";
  try {
    hostname = new URL(tab.url).hostname.replace(/^www\./, "");
  } catch {
    // A new tab may not have a URL yet.
  }
  const cached = cache.get(tab.id);
  if (cached?.hostname === hostname && cached.group === tab.group && cached.url === tab.favIconUrl) {
    return cached.icon;
  }
  const icon = document.createElement("span");
  cache.set(tab.id, {icon, hostname, group: tab.group, url: tab.favIconUrl});
  icon.className = "site-icon";
  icon.setAttribute("aria-hidden", "true");
  if (tab.group) {
    icon.classList.add("folder-icon");
    return icon;
  }

  if (hostname) {
    icon.textContent = hostname[0].toUpperCase();
    icon.classList.add("site-initial");
  } else {
    icon.classList.add("page-icon");
  }

  if (typeof tab.favIconUrl === "string" && SHOWN_ICON.test(tab.favIconUrl)) {
    const image = document.createElement("img");
    image.alt = "";
    image.draggable = false;
    image.decoding = "async";
    image.loading = "lazy";
    image.referrerPolicy = "no-referrer";
    image.onload = () => {
      icon.classList.add("has-image");
      icon.replaceChildren(image);
    };
    image.onerror = () => image.remove();
    icon.append(image);
    image.src = tab.favIconUrl;
  }
  return icon;
}

setInterval(() => {
  const now = Date.now();
  for (const badge of $("tree").querySelectorAll(".tab-age")) updateAge(badge, now);
}, 60000);

const TAB_DRAG_TYPE = "application/x-context-tree-tab";
const TAB_PINNED_DRAG_TYPE = "application/x-context-tree-pinned";
const GROUP_DRAG_TYPE = "application/x-context-tree-group";

function hasDragType(dataTransfer, type) {
  const types = dataTransfer?.types;
  if (!types) return false;
  return typeof types.includes === "function" ? types.includes(type) : Array.from(types).includes(type);
}

function parseDragData(dataTransfer) {
  const raw = dataTransfer?.getData?.(TAB_DRAG_TYPE) || dataTransfer?.getData?.(GROUP_DRAG_TYPE);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && Number.isInteger(parsed.windowId)) {
      if (Number.isInteger(parsed.groupId) || (typeof parsed.tabId === "string" && parsed.tabId)) return parsed;
    }
  } catch {}
  return null;
}

// Marks where a drop goes. `card` is the group that would take the tab at its top level.
function setDropTarget(row, position, card) {
  if (dropTargetRow !== row) dropTargetRow?.removeAttribute("data-drop-target");
  dropTargetRow = row;
  if (row && row.dataset.dropTarget !== position) row.dataset.dropTarget = position;
  if (dropCard === card) return;
  dropCard?.removeAttribute("data-drop-into");
  dropCard = card;
  card?.setAttribute("data-drop-into", "true");
}

function clearDropTarget() {
  dragPoint = undefined;
  setDropTarget();
}

function isDragging() {
  return draggedTabId !== undefined || draggedGroupId !== undefined;
}

function endTabDrag() {
  if (!isDragging()) return;
  draggedTabId = undefined;
  draggedGroupId = undefined;
  clearDropTarget();
  scheduleRender();
}

// Returns `position` when the current tree allows placing `source` (tab ID or virtual {id, pinned}) there, otherwise null.
function placement(source, target, position) {
  if (selectionMode) return null;
  const node = typeof source === "string" ? tabsById.get(source) : source;
  const allowed = TreeNav.canPlace(node, target, position, {
    parentOf: id => tabsById.get(id)?.parentId ?? null,
    firstUnpinnedId,
    lastPinnedId,
  });
  return allowed ? position : null;
}

function rowEntry(target) {
  return target?.closest?.('#tree [role="treeitem"]') ?? null;
}

// A group goes before or after a whole top-level branch or another group.
function groupDropTarget(event) {
  let entry = rowEntry(event.target);
  while (entry && entry.parentElement !== treeElement) entry = rowEntry(entry.parentElement);
  const last = treeElement.lastElementChild;
  if (!entry && last && event.clientY >= last.getBoundingClientRect().bottom) entry = last;
  const tab = tabsById.get(entry?.dataset.tabId);
  const group = groupsById.get(entry?.dataset.groupId);
  if ((!tab && !group) || tab?.pinned || group?.id === draggedGroupId) return {};
  const {top, height} = entry.getBoundingClientRect();
  return {row: entry, tab, group, position: event.clientY - top < height / 2 ? "before" : "after"};
}

// Below the rows, a dragged tab goes after the last group. Without a group there, the last row takes the drop.
function dropAfterLastGroup(event) {
  const last = treeElement.lastElementChild;
  const group = groupsById.get(last?.dataset.groupId);
  if (!group || tabsById.get(draggedTabId)?.pinned || event.clientY < last.getBoundingClientRect().bottom) return {};
  return {row: treeElement, group, position: "append"};
}

// A drop beside or inside the tab of a tree item.
function besideTab(source, entry, position) {
  const tab = tabsById.get(entry?.dataset.tabId);
  if (!tab) return {};
  const node = typeof source === "string" ? tabsById.get(source) : source;
  const topLevel = tab.groupId && !tab.parentId && !node?.pinned && position !== "inside";
  return {
    row: rowCache.get(tab.id).row,
    tab,
    position: placement(source, tab, position),
    card: topLevel ? entry.closest(".tab-group") : undefined,
  };
}

// A drop outside a group's card, right above or below it. From another window, a tab goes beside a tab, never beside a
// group.
function besideCard(card, position, source, crossWindow) {
  const node = crossWindow ? source : tabsById.get(source);
  if (node?.pinned) return {};
  if (!crossWindow) return {row: card, group: groupsById.get(card.dataset.groupId), position};
  if (position === "before") return besideTab(source, card.previousElementSibling, "after");
  const next = card.nextElementSibling;
  return next ? besideTab(source, next, "before") : {row: treeElement, position: "append"};
}

// The group whose card a point between the top-level rows is next to, and the side of the card.
const GROUP_GAP = 6;
function nextCard({target, clientX, clientY}) {
  const cardAt = y => document.elementFromPoint(clientX, y)?.closest("#tree .tab-group");
  if (target === treeElement) {
    const above = cardAt(clientY - GROUP_GAP);
    return {card: above ?? cardAt(clientY + GROUP_GAP), position: above ? "after" : "before"};
  }
  const previous = target?.parentElement === treeElement && target.previousElementSibling;
  return {card: previous?.dataset?.groupId ? previous : null, position: "after"};
}

// The bottom edge of a group's card is the end of the group, also when its last row is a child.
function isLastRow(entry, card) {
  if (entry.getAttribute("aria-expanded") === "true") return false;
  for (let item = entry; item !== card; item = item.parentElement.parentElement) {
    if (item.parentElement.lastElementChild !== item) return false;
  }
  return true;
}

// A place in a group's card that no row covers: the gap above a row, or the edge above the name or below the last row.
function insideCard({target, clientY}, card, source, crossWindow) {
  const entry = rowEntry(target);
  if (entry !== card) return target === entry ? besideTab(source, entry, "before") : {};
  if (clientY < card.firstElementChild.getBoundingClientRect().top) {
    return besideCard(card, "before", source, crossWindow);
  }
  const last = card.lastElementChild.lastElementChild;
  const below = last?.dataset.tabId && clientY >= last.getBoundingClientRect().bottom;
  return below ? besideTab(source, last, "after") : {};
}

// The row that a point beside the rows is level with: in the indentation, or in the space above the first row, where
// `clientY` moves down to it.
function levelWithRow(event) {
  const {left, right, top, bottom} = treeElement.getBoundingClientRect();
  if (event.target?.closest?.("#tree .row") || !(event.clientY < bottom)) return event;
  const clientY = Math.max(event.clientY, top);
  const target = document.elementFromPoint((left + right) / 2, clientY);
  return treeElement.contains(target)
    ? {target, clientX: event.clientX, clientY, dataTransfer: event.dataTransfer}
    : event;
}

function dropTarget(dragEvent) {
  if (selectionMode) return {};
  if (draggedGroupId !== undefined) return groupDropTarget(dragEvent);
  const event = levelWithRow(dragEvent);
  if (hasDragType(event.dataTransfer, GROUP_DRAG_TYPE)) {
    return Number.isInteger(windowId) ? {row: treeElement, position: "append"} : {};
  }
  const crossWindow =
    draggedTabId === undefined && Number.isInteger(windowId) && hasDragType(event.dataTransfer, TAB_DRAG_TYPE);
  if (draggedTabId === undefined && !crossWindow) return {};
  const pinned = crossWindow
    ? hasDragType(event.dataTransfer, TAB_PINNED_DRAG_TYPE)
    : tabsById.get(draggedTabId)?.pinned;
  const source = crossWindow ? {id: null, pinned} : draggedTabId;
  const row = event.target?.closest?.("#tree .row");
  const card = event.target?.closest?.("#tree .tab-group");
  if (!row) {
    if (card) return insideCard(event, card, source, crossWindow);
    const beside = nextCard(event);
    if (beside.card) return besideCard(beside.card, beside.position, source, crossWindow);
    // The gap above a row is its top edge.
    const below = rowEntry(event.target);
    if (below) return besideTab(source, below, "before");
    if (!crossWindow) return dropAfterLastGroup(event);
    if (pinned && firstUnpinnedId !== undefined) return {};
    return {row: treeElement, position: "append"};
  }
  const group = groupsById.get(row.parentElement.dataset.groupId);
  const {top, height} = row.getBoundingClientRect();
  if (group) {
    if (pinned) return {};
    if (!crossWindow && event.clientY - top < height / 3) return {row, group, position: "before"};
    // As in Firefox's vertical tabs: first in an open group, last in a collapsed one.
    const tabs = card.children[1];
    return tabs ? besideTab(source, tabs.firstElementChild, "before") : {row, group, position: "inside", card};
  }
  const entry = row.parentElement;
  const last = card && isLastRow(entry, card);
  const line = row.querySelector(".tab")?.offsetHeight;
  const lineHeight = line && Math.min(height, line + row.clientTop * 2);
  const zone = TreeNav.dropZone(event.clientY - top, height, lineHeight, last ? 3 : 4);
  return besideTab(source, last && zone === "after" ? card.lastElementChild.lastElementChild : entry, zone);
}

function setFocusedRow(id) {
  if (focusedId === id) return;
  rowCache.get(focusedId)?.entry.setAttribute("tabindex", "-1");
  focusedId = id;
  rowCache.get(id)?.entry.setAttribute("tabindex", "0");
}

function focusRow(id) {
  setFocusedRow(id);
  const cached = rowCache.get(id);
  if (!cached?.entry.isConnected) return;
  cached.entry.focus({preventScroll: true});
  cached.row.scrollIntoView({block: "nearest"});
}

// The tab that an undo is reopening, until its row shows. It then gets the focus from the row that has it.
let reopenedRow;
// The current tab in the latest render.
let currentId;
// When the user last pressed or scrolled something in the list, or moved the mouse in it.
let touchedAt = 0;
// Where the list was after it last scrolled to the current tab.
let revealedTop;
let revealTimer;
const TOUCH_PAUSE = 500;

function touchList() {
  reopenedRow = undefined;
  touchedAt = Date.now();
  clearTimeout(revealTimer);
}

function listInUse() {
  return !!(
    pressed ||
    isDragging() ||
    dragPoint ||
    renderedFilter ||
    renaming ||
    selection.size > 1 ||
    !$("tab-menu").hidden ||
    document.querySelector("dialog[open]")
  );
}

// The ID of the tab's row, or of the one that hides it: its closest shown parent or its collapsed group. Undefined when
// the search leaves out all of them.
function rowHolding(id) {
  const shown = rowId => rowCache.get(rowId)?.entry.isConnected;
  const group = groupRowId({id: tabsById.get(id)?.groupId});
  let tab = tabsById.get(id);
  while (tab && !shown(tab.id)) tab = tabsById.get(tab.parentId);
  return tab?.id ?? (shown(group) ? group : undefined);
}

// After the list scrolls by itself, a click can be meant for what was under the mouse before. So for a moment a press
// works only on that, with everything that follows from it: a click, a menu, a drag.
const SEEN_AFTER = 600;
let mousePlace;
// Whether a mouse button is down in the list.
let pressed = false;
// {aim, until}: what the mouse pointed at, and when a press counts again.
let heldAim;
let pressIgnored = false;

// Names what a press on this element is for: the row, and its button or link.
function aimOf(element) {
  const entry = rowEntry(element);
  const control = element?.closest?.("button, a");
  const row = entry?.dataset.groupId ?? entry?.dataset.tabId ?? "";
  return `${row} ${control ? control.id || control.className + (control.href ?? "") : ""}`;
}

function scrollToRow(id) {
  const row = rowCache.get(id)?.row;
  const top = mainElement.scrollTop;
  const aim = mousePlace && aimOf(document.elementFromPoint(mousePlace.x, mousePlace.y));
  row?.scrollIntoView({block: "nearest"});
  revealedTop = mainElement.scrollTop;
  if (revealedTop === top) return;
  // A second scroll soon after the first still protects what was there before both.
  const held = {aim: heldAim && performance.now() < heldAim.until ? heldAim.aim : aim, until: Infinity};
  heldAim = held;
  requestAnimationFrame(() => {
    held.until = performance.now() + SEEN_AFTER;
  });
}

function onMousePress(event) {
  pressIgnored =
    !!heldAim &&
    mainElement.contains(event.target) &&
    event.timeStamp < heldAim.until &&
    aimOf(event.target) !== heldAim.aim;
  pressed = !pressIgnored && mainElement.contains(event.target);
  stopIgnored(event);
}

function stopIgnored(event) {
  // A click by script or keyboard, such as Enter on a button, comes without a press.
  if (!pressIgnored || !mainElement.contains(event.target) || (event.type === "click" && !event.detail)) return;
  event.preventDefault();
  event.stopPropagation();
}

window.addEventListener("mousedown", onMousePress, true);
for (const type of ["click", "dblclick", "auxclick", "contextmenu", "dragstart"]) {
  window.addEventListener(type, stopIgnored, true);
}
for (const type of ["mouseup", "dragend", "blur"]) {
  window.addEventListener(
    type,
    () => {
      pressed = false;
    },
    true,
  );
}
window.addEventListener(
  "keydown",
  () => {
    pressIgnored = false;
  },
  true,
);
window.addEventListener(
  "mousemove",
  event => {
    const {screenX, screenY} = mousePlace ?? {};
    mousePlace = {x: event.clientX, y: event.clientY, screenX: event.screenX, screenY: event.screenY};
    if (!event.buttons) pressed = false;
    // Rows that move under a still mouse can send this too.
    const moved = event.screenX !== screenX || event.screenY !== screenY;
    if (moved && mainElement.contains(event.target)) touchList();
  },
  true,
);

// Scrolls to the current tab when another one became current outside the sidebar, and leaves the list alone while the
// user does something in it. Just after a key press, click, scroll or mouse move it waits, and a further one keeps the list
// there. When the sidebar opens, the list starts at the current tab.
function revealCurrentTab(tabs) {
  const id = tabs.find(tab => tab.active)?.id;
  const opening = currentId === undefined;
  const changed = id !== currentId;
  const ownChange = runningActions > 0 || actionToRender;
  if (!runningActions) actionToRender = false;
  currentId = id;
  if (!changed) return;
  clearTimeout(revealTimer);
  if (opening) {
    rowCache.get(rowHolding(id))?.row.scrollIntoView({block: "nearest"});
    revealedTop = mainElement.scrollTop;
    return;
  }
  if (ownChange || listInUse()) return;
  const wait = touchedAt + TOUCH_PAUSE - Date.now();
  if (wait <= 0) {
    scrollToRow(rowHolding(id));
    return;
  }
  revealTimer = setTimeout(() => {
    if (!listInUse()) scrollToRow(rowHolding(id));
  }, wait);
}

function onListScroll() {
  refreshDropTarget();
  if (mainElement.scrollTop !== revealedTop) touchList();
  revealedTop = undefined;
}

// Moves the roving focus off a row that is about to disappear.
function focusNeighbor(id) {
  if (focusedId !== id) return;
  const index = treeItems.findIndex(item => item.id === id);
  // The row of a group whose only tab this is disappears with it.
  const groupId = tabsById.get(id)?.groupId;
  const lastOfGroup = groupId && orderedTabs.filter(tab => tab.groupId === groupId).length === 1;
  const stays = item => !(lastOfGroup && item.id === groupRowId({id: groupId}));
  const neighbor = treeItems[index + 1] ?? treeItems.slice(0, Math.max(index, 0)).findLast(stays);
  if (neighbor) setFocusedRow(neighbor.id);
}

const treeElement = $("tree");
const mainElement = treeElement.closest?.("main") ?? treeElement.parentElement;
// Rows use delegated handlers so cached rows never hold stale tab objects.
treeElement.ondragstart = event => {
  const entry = rowEntry(event.target);
  if (!entry || selectionMode || !event.target.closest(".tab, .note-preview")) return;
  const tab = tabsById.get(entry.dataset.tabId);
  const group = groupsById.get(entry.dataset.groupId);
  if (!tab && !group) return;
  if (group) event.dataTransfer.setData(GROUP_DRAG_TYPE, JSON.stringify({windowId, groupId: group.id}));
  else {
    event.dataTransfer.setData(
      TAB_DRAG_TYPE,
      JSON.stringify({windowId, tabId: entry.dataset.tabId, pinned: !!tab.pinned}),
    );
  }
  if (tab?.pinned) event.dataTransfer.setData(TAB_PINNED_DRAG_TYPE, "1");
  if (event.target.closest(".note-preview")) {
    // Show the title line, not the note text, so a drag looks the same wherever it starts.
    const title = rowCache.get(entry.dataset.groupId ?? entry.dataset.tabId).row.querySelector(".tab");
    const {left, width, height} = title.getBoundingClientRect();
    event.dataTransfer.setDragImage(title, Math.min(Math.max(event.clientX - left, 0), width), height / 2);
  }
  event.dataTransfer.effectAllowed = "move";
  if (group) draggedGroupId = group.id;
  else draggedTabId = entry.dataset.tabId;
  closeTabMenu();
};
// A drag that ends with Esc over another window sends no event there.
const dragChannel = new BroadcastChannel("tab-drag");
dragChannel.onmessage = clearDropTarget;
treeElement.ondragend = () => {
  endTabDrag();
  dragChannel.postMessage("ended");
};
// Closing the dragged tab can close its window, and then no dragend comes.
window.addEventListener("pagehide", () => {
  if (isDragging()) dragChannel.postMessage("ended");
});
function markDropTarget(event) {
  const {row, position, card} = dropTarget(event);
  if (position) setDropTarget(row, position, card);
  else setDropTarget();
}
function onDragOver(event) {
  const {clientX, clientY, dataTransfer} = event;
  dragPoint = {clientX, clientY, dataTransfer: {types: Array.from(dataTransfer.types ?? [])}};
  markDropTarget(event);
  // Firefox sends a drop only when the last dragover was accepted, and the list can scroll a place under the pointer
  // after that. So a tab or group is accepted everywhere in the list, and a drop without a mark does nothing.
  const ours = isDragging() || hasDragType(dataTransfer, TAB_DRAG_TYPE) || hasDragType(dataTransfer, GROUP_DRAG_TYPE);
  if (!ours || selectionMode) return;
  event.preventDefault();
  dataTransfer.dropEffect = "move";
}
// Firefox can send no dragover while the pointer rests, so rows that move under it need their mark from here.
function refreshDropTarget() {
  if (!dragPoint) return;
  const target = document.elementFromPoint(dragPoint.clientX, dragPoint.clientY);
  if (mainElement.contains(target)) markDropTarget({...dragPoint, target});
  else setDropTarget();
}
function onDragLeave(event) {
  // The mark can be on another row than the one under the pointer, and dragover moves it.
  if (!(event.relatedTarget instanceof Node && mainElement?.contains(event.relatedTarget))) clearDropTarget();
}
// When the pointer jumps out of the list, Firefox sends no dragleave: only a dragover elsewhere on the page, or dragexit
// for the whole page.
document.addEventListener("dragover", event => {
  if (!mainElement.contains(event.target)) clearDropTarget();
});
document.addEventListener("dragexit", event => {
  if (!event.relatedTarget) clearDropTarget();
});
function onDrop(event) {
  const {tab, group, position} = dropTarget(event);
  if (!position) {
    clearDropTarget();
    return;
  }
  event.preventDefault();
  const localTabId = draggedTabId;
  const localGroupId = draggedGroupId;
  const payload = parseDragData(event.dataTransfer);
  endTabDrag();
  clearDropTarget();
  if (payload && Number.isInteger(windowId) && payload.windowId !== windowId) {
    const wholeGroup = payload.groupId !== undefined;
    const last = group && groupTabs(group).findLast(item => !item.parentId);
    const params = {
      windowId: payload.windowId,
      targetWindowId: windowId,
      ...(wholeGroup ? {groupId: payload.groupId} : {tabIds: [payload.tabId], includeDescendants: true}),
      ...(last
        ? {targetId: last.id, position: "after"}
        : tab && position !== "append"
          ? {targetId: tab.id, position}
          : {}),
    };
    void action(async () => {
      const {moved} = await call(wholeGroup ? "group.move" : "tab.move", params);
      if (savedContextName) showNamedStatus(savedContextName, mark => tp("sidebarMovedTabs", moved, mark));
      else showStatus(tp("sidebarMovedTabsUnnamed", moved));
    });
    return;
  }
  const target = group ? {targetGroupId: group.id} : {targetId: tab?.id};
  if (localGroupId !== undefined) {
    void action(() => call("group.place", {groupId: localGroupId, ...target, position}));
    return;
  }
  const tabId = localTabId ?? payload?.tabId;
  if (tabId && group) {
    void action(() => call("tab.place", {tabId, ...target, position: position === "append" ? "after" : position}));
    return;
  }
  if (!tabId || !tab || position === "append") return;
  void action(() => call("tab.place", {tabId, targetId: tab.id, position}));
}
treeElement.ondragover = event => {
  event.stopPropagation?.();
  onDragOver(event);
};
treeElement.ondragleave = event => {
  event.stopPropagation?.();
  onDragLeave(event);
};
treeElement.ondrop = event => {
  event.stopPropagation?.();
  onDrop(event);
};
if (mainElement && mainElement !== treeElement) {
  mainElement.ondragover = onDragOver;
  mainElement.ondragleave = onDragLeave;
  mainElement.ondrop = onDrop;
  mainElement.onscroll = onListScroll;
  // Right-clicks that no row took: the space below the tabs, and the New tab button.
  mainElement.oncontextmenu = event => {
    if (!event.defaultPrevented) openWindowMenu(event);
  };
}
treeElement.onmousedown = event => {
  // Row buttons are pointer shortcuts with keyboard equivalents; keep focus on the tree item.
  if (event.target.closest?.("[data-action]")) event.preventDefault();
};
// Whether a click on this tab's row folds or expands its branch instead of only showing the tab. Search results stay
// expanded.
function foldsOnClick(tab) {
  return (
    clickFolds && tab.active && !selectionMode && !renderedFilter && lastTree.some(other => other.parentId === tab.id)
  );
}
treeElement.onauxclick = followNoteLink;
// The last click on a note's "more" or "less". The control moves away then, so the second click of a double click lands on
// what took its place, where it would switch tabs, collapse a group, or open a tab with the button below the tree. A
// browser can also count that one as a first click.
let moreClick = null;
function repeatsMoreClick({detail, timeStamp, clientX, clientY}) {
  if (!moreClick) return false;
  const near = Math.hypot(clientX - moreClick.clientX, clientY - moreClick.clientY) < 5;
  return detail > 1 || (near && timeStamp - moreClick.timeStamp < 500);
}
document.addEventListener(
  "click",
  event => {
    if (repeatsMoreClick(event)) {
      event.preventDefault();
      event.stopPropagation();
    } else moreClick = event.target.closest?.(".note-more") ? event : null;
  },
  true,
);
treeElement.onclick = event => {
  endTypeahead();
  if (followNoteLink(event)) return;
  const entry = rowEntry(event.target);
  const command = event.target.closest("[data-action]")?.dataset.action;
  const group = entry && groupsById.get(entry.dataset.groupId);
  if (group) {
    if (command === "note") toggleNote({id: entry.dataset.groupId});
    else if (event.target.closest(".row")) {
      setFocusedRow(entry.dataset.groupId);
      if (!renderedFilter) void action(() => groupOperations.collapse(group, !group.collapsed));
    }
    return;
  }
  const tab = entry && tabsById.get(entry.dataset.tabId);
  if (!tab) return;
  if (command === "fold") {
    void action(() => call("tab.fold", {tabId: tab.id, folded: !tab.folded}));
  } else if (command === "note") {
    toggleNote(tab);
  } else if (command === "mute") {
    void action(() => muteTabs([tab], !tab.muted));
  } else if (command === "close") {
    focusNeighbor(tab.id);
    void action(() => closeTabs([tab]));
  } else if (event.target.closest(".tab, .note-preview")) {
    setFocusedRow(tab.id);
    if (event.shiftKey) selectRange(tab.id);
    else if (selectionMode) toggleTab(tab.id);
    else {
      // The first click of a double click may have made the tab active: the second one must not fold it then.
      const current = lastTree.find(other => other.id === tab.id) ?? tab;
      if (!(event.detail > 1) || clicked.id !== tab.id) clicked = {id: tab.id, active: current.active};
      if (clicked.active && foldsOnClick(current)) {
        void action(() => call("tab.fold", {tabId: tab.id, folded: !tab.folded}));
      } else void action(() => call("tab.focus", {tabId: tab.id}));
    }
  }
};
treeElement.oncontextmenu = event => {
  const entry = rowEntry(event.target);
  const group = entry && groupsById.get(entry.dataset.groupId);
  if (group && (event.target === entry || event.target.closest(".row"))) {
    setFocusedRow(entry.dataset.groupId);
    openGroupMenu(event, group, rowCache.get(entry.dataset.groupId).row);
    return;
  }
  const tab = entry && tabsById.get(entry.dataset.tabId);
  if (!tab || (event.target !== entry && !event.target.closest(".row"))) return;
  setFocusedRow(tab.id);
  openTabMenu(event, tab, rowCache.get(tab.id).row);
};
treeElement.onkeydown = event => {
  if (event.isComposing) return;
  const entry = rowEntry(event.target);
  if (!entry || event.target !== entry) return;
  const index = treeItems.findIndex(item => item.id === (entry.dataset.groupId ?? entry.dataset.tabId));
  if (index < 0) return;
  touchList();
  setFocusedRow(treeItems[index].id);
  const pressed = pageKeyFromEvent(event, isMac);
  if (ROW_KEYS.has(pressed)) {
    event.preventDefault();
    if (!event.repeat) runRowKey(treeItems[index].id, pressed);
    return;
  }
  const plain = !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey;
  if (event.key === "Backspace" && plain && Date.now() - typeaheadAt < TYPEAHEAD_PAUSE) {
    event.preventDefault();
    if (typeaheadBuffer) setTypeahead(typeaheadBuffer.slice(0, -1));
    return;
  }
  // The title line, not the row: a shown note makes the row taller than its neighbours.
  const rowHeight = (rowCache.get(focusedId)?.row.querySelector(".tab")?.offsetHeight + 2 || 28) + 2;
  const command = TreeNav.keyAction(event, {
    items: treeItems,
    index,
    selectionMode,
    mac: isMac,
    rtl: getComputedStyle(treeElement).direction === "rtl",
    pageSize: Math.max(1, Math.floor((treeElement.parentNode.clientHeight || window.innerHeight) / rowHeight) - 2),
  });
  if (!command) return;
  event.preventDefault();
  // Holding the key must not go on to close the next rows.
  if (command.type === "close" && event.repeat) return;
  if (command.type !== "typeahead") endTypeahead();
  runTreeCommand(command, index);
};

const ROW_KEYS = new Set(["duplicate", "rename", "note", "move"].map(id => pageKey(id, isMac)));

// Runs the action that shows this key in the row's menu.
function runRowKey(id, key) {
  const group = groupsById.get(id);
  const sections = group ? groupMenuSections(group) : tabMenuSections(tabsById.get(id));
  const item = sections.flat().find(entry => entry.key === key && entry.enabled !== false);
  if (item) void action(item.run);
}

// Shift+arrows onto a group's row, coming from the row at `index`. A group's name is no tab, so the range ends at the
// next tab toward its start.
function selectRangeToGroup(id, index) {
  if (!selectionMode) {
    setSelectionMode(true);
    selectionAnchor = treeItems[index].id;
  }
  const at = treeItems.findIndex(item => item.id === id);
  const anchor = treeItems.findIndex(item => item.id === selectionAnchor);
  const between = anchor < at ? treeItems.slice(Math.max(anchor, 0), at).reverse() : treeItems.slice(at, anchor + 1);
  const end = anchor < 0 ? undefined : between.find(item => tabsById.has(item.id));
  if (end) selectRange(end.id);
  else renderTree(lastTree);
}

// Keyboard commands for a group's row. `index` is the row that had the focus.
function runGroupCommand(command, group, index) {
  const id = groupRowId(group);
  if (command.type === "range") {
    setFocusedRow(id);
    selectRangeToGroup(id, index);
  }
  if (command.type === "focus" || command.type === "range") focusRow(id);
  else if (command.type === "close") {
    const index = treeItems.findIndex(item => item.id === id);
    const next = treeItems.slice(index + 1).find(item => item.level === 1) ?? treeItems[index - 1];
    if (next) setFocusedRow(next.id);
    void action(() => groupOperations.close(group));
  } else if (["expand", "collapse", "activate", "toggle"].includes(command.type) && !renderedFilter) {
    void action(() => groupOperations.collapse(group, !group.collapsed));
  }
}

// Alt+Shift+arrows, when the moved row or the one it moves past is a group.
function placeAtGroup(source, target, position) {
  const group = groupsById.get(source.id);
  const targetGroup = groupsById.get(target.id);
  const nested = group && position === "inside";
  if (nested || source.pinned || target.pinned) {
    showStatus(nested ? t("sidebarGroupNesting") : t("sidebarPinnedBoundary"));
    statusLine.rendered(statusLineSubject(lastTree, savedContextName, tabGroups));
    return;
  }
  const at = targetGroup ? {targetGroupId: targetGroup.id} : {targetId: target.id};
  void action(() =>
    group
      ? call("group.place", {groupId: group.id, ...at, position})
      : call("tab.place", {tabId: source.id, ...at, position}),
  );
}

function runTreeCommand(command, index) {
  const item = treeItems[command.index ?? index];
  if (command.type === "exit-selection") {
    setSelectionMode(false);
    renderTree(lastTree);
    return;
  }
  if (command.type === "place") {
    const target = treeItems[command.target];
    if (target && (groupsById.has(item.id) || groupsById.has(target.id))) {
      placeAtGroup(item, target, command.position);
      return;
    }
  } else if (command.type !== "typeahead" && groupsById.has(item?.id)) {
    runGroupCommand(command, groupsById.get(item.id), index);
    return;
  }
  const tab = tabsById.get(item?.id);
  if (command.type !== "typeahead" && !tab) return;
  switch (command.type) {
    case "focus":
      focusRow(tab.id);
      break;
    case "range":
      if (!selectionMode) {
        setSelectionMode(true);
        selectionAnchor = treeItems[index].id;
      }
      setFocusedRow(tab.id);
      selectRange(tab.id);
      focusRow(tab.id);
      break;
    case "expand":
    case "collapse":
      if (renderedFilter) {
        // Search results stay expanded; move like a plain tree instead.
        const target = command.type === "expand" ? command.index + 1 : TreeNav.parentIndex(treeItems, command.index);
        if (treeItems[target]?.level !== undefined) focusRow(treeItems[target].id);
        break;
      }
      void action(() => call("tab.fold", {tabId: tab.id, folded: command.type === "collapse"}));
      break;
    case "activate":
      void action(() => call("tab.focus", {tabId: tab.id}));
      break;
    case "toggle":
      toggleTab(tab.id);
      break;
    case "close":
      focusNeighbor(tab.id);
      void action(() => closeTabs([tab]));
      break;
    case "place": {
      let target = tabsById.get(treeItems[command.target]?.id);
      if (command.position === "before" && target?.splitId && target.splitId !== tab.splitId) {
        // Nothing fits between the two tabs of a split view, so the row goes above both.
        const first = lastTree.find(item => item.splitId === target.splitId);
        if (first.parentId === target.parentId) target = first;
      }
      if (!target || !placement(tab.id, target, command.position)) {
        showStatus(t("sidebarPinnedBoundary"));
        // No action renders after it, so the tree as shown is the state it describes.
        statusLine.rendered(statusLineSubject(lastTree, savedContextName, tabGroups));
        break;
      }
      void action(() => call("tab.place", {tabId: tab.id, targetId: target.id, position: command.position}));
      break;
    }
    case "typeahead": {
      setTypeahead(typeaheadBuffer + command.char);
      const match = TreeNav.typeahead(treeItems, index, typeaheadBuffer);
      if (match >= 0) focusRow(treeItems[match].id);
      break;
    }
  }
}

function setTypeahead(text) {
  clearTimeout(typeaheadTimer);
  typeaheadBuffer = text;
  typeaheadAt = Date.now();
  typeaheadTimer = setTimeout(() => {
    typeaheadBuffer = "";
  }, 700);
}

// Any other key or a click ends type-to-find.
function endTypeahead() {
  typeaheadBuffer = "";
  typeaheadAt = 0;
}

function includeBranch(set, id, byId) {
  for (let node = byId.get(id); node && !set.has(node.id); node = byId.get(node.parentId)) {
    set.add(node.id);
  }
}

function updateActiveRows(tabs) {
  const active = tabs.find(tab => tab.active)?.id;
  const byId = new Map(tabs.map(tab => [tab.id, tab]));
  const activePath = new Set();
  includeBranch(activePath, active, byId);
  if (byId.get(active)?.groupId) activePath.add(groupRowId({id: byId.get(active).groupId}));
  for (const [id, {entry, row, group, preview, tooltip}] of rowCache) {
    setAttr(entry, "aria-current", id === active ? "true" : null);
    const tab = byId.get(id);
    if (tab) {
      const folds = foldsOnClick(tab);
      setAttr(row, "data-click-folds", folds ? "true" : null);
      const hint = folds && (tab.folded ? t("sidebarClickExpands") : t("sidebarClickCollapses"));
      const title = hint ? `${tooltip} · ${hint}` : tooltip;
      for (const part of [row.querySelector(".tab"), preview]) {
        if (part && part.title !== title) part.title = title;
      }
    }
    const onPath = String(activePath.has(id));
    if (row.dataset.activePath !== onPath) row.dataset.activePath = onPath;
    if (group && group.dataset.activePath !== onPath) group.dataset.activePath = onPath;
  }
  for (const [id, {button}] of pinnedButtons) {
    setAttr(button, "aria-current", id === active ? "true" : null);
  }
}

const rowFields = [
  "id",
  "parentId",
  "folded",
  "title",
  "url",
  "pinned",
  "discarded",
  "failed",
  "group",
  "openedAt",
  "lastUsedAt",
  "favIconUrl",
  "note",
  "label",
  "pageTitle",
  "audible",
  "muted",
  "groupId",
  "splitId",
  "cookieStoreId",
];

function refreshTree(tabs, groups = []) {
  if (isDragging()) return;
  const sameGroups = JSON.stringify(groups) === JSON.stringify(tabGroups);
  tabGroups = groups;
  const sameRows =
    sameGroups &&
    $("filter").value.trim().toLowerCase() === renderedFilter &&
    tabs.length === lastTree.length &&
    tabs.every((tab, index) => rowFields.every(field => tab[field] === lastTree[index][field]));
  if (!sameRows) {
    renderTree(tabs);
    revealCurrentTab(tabs);
    return;
  }
  if (tabs.some((tab, index) => tab.active !== lastTree[index].active)) updateActiveRows(tabs);
  lastTree = tabs;
  // The tab menu also reads fields that no row shows, such as active.
  tabsById = new Map(tabs.map(tab => [tab.id, tab]));
  orderedTabs = orderedTabs.map(tab => tabsById.get(tab.id));
  selectionChanged();
  revealCurrentTab(tabs);
}

// Sets or removes an attribute only when it changes, so unchanged rows cause no DOM mutations.
function setAttr(element, name, value) {
  if (value === null || value === undefined) {
    if (element.hasAttribute(name)) element.removeAttribute(name);
  } else if (element.getAttribute(name) !== String(value)) {
    element.setAttribute(name, String(value));
  }
}

// Reorders `parent`'s children to match `nodes`, moving only nodes that are out of place.
function syncChildren(parent, nodes) {
  let current = parent.firstChild;
  for (const node of nodes) {
    if (node === current) current = current.nextSibling;
    else parent.insertBefore(node, current);
  }
  while (current) {
    const next = current.nextSibling;
    current.remove();
    current = next;
  }
}

function pinIcon() {
  const icon = document.createElement("span");
  icon.className = "pin-icon";
  icon.setAttribute("aria-hidden", "true");
  return icon;
}

function tabTooltip(tab, name = tab.title) {
  return joinTexts([name, otherPageTitle(tab), Containers.describe(tab)]);
}

function renderPinnedTabs(tabs) {
  const section = $("pinned-tabs");
  const shortcuts = $("pinned-shortcuts");
  const pinned = tabs.filter(tab => tab.pinned);
  const nodes = pinned.map(tab => {
    const id = tab.id;
    let shortcut = pinnedButtons.get(id);
    if (!shortcut) {
      const button = document.createElement("button");
      button.type = "button";
      button.onclick = () => action(() => call("tab.focus", {tabId: id}));
      button.oncontextmenu = event => openTabMenu(event, tabsById.get(id), button, () => button.focus());
      const label = document.createElement("span");
      label.className = "tab-title";
      shortcut = {button, label};
      pinnedButtons.set(id, shortcut);
    }
    const {button, label} = shortcut;
    if (label.textContent !== tab.title) label.textContent = tab.title;
    const tooltip = tabTooltip(tab, withFailure(tab, tab.title));
    if (button.title !== tooltip) button.title = tooltip;
    shortcut.audio = audioIcon(tab, shortcut.audio);
    const containerKey = JSON.stringify(Containers.key(tab));
    if (shortcut.containerKey !== containerKey) {
      shortcut.containerKey = containerKey;
      shortcut.container = Containers.mark(tab);
    }
    const description = [Containers.describe(tab), audioDescription(tab)].filter(Boolean).join(". ");
    setAttr(button, "aria-description", description || null);
    shortcut.failed = tab.failed ? (shortcut.failed ?? failedMark(tab)) : null;
    syncChildren(
      button,
      [siteIcon(tab, pinnedSiteIcons), label, shortcut.failed, shortcut.container, shortcut.audio].filter(Boolean),
    );
    return button;
  });
  const focused = document.activeElement;
  const hadFocus = shortcuts.contains(focused);
  for (const id of pinnedButtons.keys()) {
    if (!tabsById.get(id)?.pinned) {
      pinnedButtons.delete(id);
      pinnedSiteIcons.delete(id);
    }
  }
  syncChildren(shortcuts, nodes);
  section.hidden = !nodes.length;
  if (hadFocus && !shortcuts.contains(document.activeElement)) {
    if (shortcuts.contains(focused)) focused.focus();
    else if (nodes.length) nodes[0].focus();
    else if (focusedId) focusRow(focusedId);
    else $("new-tab").focus();
  }
}

function rowButton(className, command) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.dataset.action = command;
  // Keyboard users reach these through arrow keys, Delete, and the context menu.
  button.tabIndex = -1;
  button.setAttribute("aria-hidden", "true");
  return button;
}

// Puts the text in a note's preview. While every note shows, returns the control that expands a long one:
// updateNoteButtons shows it.
function fillNote(preview, note, full) {
  // Blank lines at the end are nothing to expand.
  preview.append(noteText(note.trimEnd()));
  if (!alwaysShowNotes) return null;
  preview.classList.toggle("clamped", !full);
  const more = rowButton("note-more", "note");
  more.textContent = full ? t("noteLess") : t("noteMore");
  more.title = full ? t("showLessOfNote") : t("showFullNote");
  more.setAttribute("aria-expanded", String(full));
  more.hidden = true;
  preview.append(more);
  return more;
}

function buildRow(tab, view, now) {
  const row = document.createElement("div");
  row.className = "row";
  row.dataset.branch = String(view.branch);
  row.dataset.discarded = String(tab.discarded);
  row.dataset.group = String(tab.group);
  if (view.selectionMode) row.dataset.selected = String(view.selected);

  if (view.branch) {
    const twist = rowButton("twist", "fold");
    twist.title = view.expanded ? t("sidebarCollapse") : t("sidebarExpand");
    twist.setAttribute("aria-expanded", String(view.expanded));
    twist.disabled = view.filtered;
    twist.dataset.count = formatNumber(view.count);
    row.append(twist);
  }

  const focus = document.createElement("div");
  focus.className = "tab";
  focus.title = joinTexts([tabTooltip(tab, view.name), splitDescription(view.split), view.age, view.lastViewed]);
  focus.draggable = !view.selectionMode;
  if (view.selectionMode) {
    const check = document.createElement("span");
    check.className = "selection-check";
    check.setAttribute("aria-hidden", "true");
    focus.append(check);
  }

  const title = document.createElement("span");
  title.className = "tab-title";
  title.textContent = tab.title;
  if (tab.pinned) focus.append(pinIcon());
  focus.append(siteIcon(tab), title);

  const failed = failedMark(tab);
  if (failed) {
    failed.setAttribute("aria-hidden", "true");
    focus.append(failed);
  }

  if (tab.discarded) {
    const unloaded = document.createElement("span");
    unloaded.className = "unloaded-icon";
    unloaded.textContent = "☾";
    unloaded.title = t("sidebarUnloadedTitle");
    unloaded.setAttribute("aria-hidden", "true");
    focus.append(unloaded);
  }

  if (view.hidden) {
    const badge = document.createElement("span");
    badge.className = "branch-count";
    badge.textContent = formatNumber(view.hidden);
    badge.title = tp("sidebarHiddenTabs", view.hidden);
    badge.setAttribute("aria-hidden", "true");
    focus.append(badge);
  }

  const split = splitMark(view.split);
  if (split) focus.append(split);

  const container = Containers.mark(tab);
  if (container) focus.append(container);

  if (hasTabAge(tab)) {
    const badge = tabAge(tab, now);
    badge.setAttribute("aria-hidden", "true");
    focus.append(badge);
  }
  row.append(focus);

  const muted = audioState(tab);
  if (muted !== null) {
    const speaker = rowButton("audio-toggle", "mute");
    speaker.dataset.muted = muted;
    speaker.title = tab.muted ? t("menuUnmuteTab") : t("menuMuteTab");
    speaker.append(audioIcon(tab));
    row.append(speaker);
  }

  let preview = null;
  let more = null;
  if (tab.note) {
    preview = document.createElement("div");
    preview.id = `note-${tab.id}`;
    preview.className = "note-preview";
    more = fillNote(preview, tab.note, view.noteFull);
    preview.title = focus.title;
    preview.draggable = focus.draggable;
    preview.hidden = !view.noteOpen;
    if (!view.alwaysShowNotes) {
      const marker = rowButton("note-marker", "note");
      marker.title = view.noteOpen ? t("hideNote") : t("showNote");
      marker.setAttribute("aria-expanded", String(view.noteOpen));
      row.append(marker);
    }
  }
  if (!view.selectionMode) {
    const close = rowButton("close-tab", "close");
    close.title = view.closesBranch ? t("menuCloseBranch") : t("menuCloseTab");
    row.append(close);
  }
  if (preview) row.append(preview);
  return {row, preview, more, tooltip: focus.title};
}

// The row at the top of a group's card.
function buildGroupRow(group, view) {
  const row = document.createElement("div");
  row.className = "row group-row";
  const twist = rowButton("twist", "fold");
  twist.title = view.expanded ? t("sidebarCollapse") : t("sidebarExpand");
  twist.setAttribute("aria-expanded", String(view.expanded));
  twist.disabled = view.filtered;
  twist.dataset.count = formatNumber(view.count);
  const focus = document.createElement("div");
  focus.className = "tab";
  focus.title = view.name;
  focus.draggable = !view.selectionMode;
  const title = document.createElement("span");
  title.className = "tab-title";
  title.textContent = view.name;
  const count = document.createElement("span");
  count.className = "branch-count";
  count.textContent = formatNumber(view.count);
  count.title = tp("paletteTabCount", view.count);
  count.setAttribute("aria-hidden", "true");
  focus.append(title, count);
  row.append(twist, focus);
  let preview = null;
  let more = null;
  if (group.note) {
    preview = document.createElement("div");
    preview.id = `note-group-${group.id}`;
    preview.className = "note-preview";
    more = fillNote(preview, group.note, view.noteFull);
    preview.title = view.name;
    preview.draggable = focus.draggable;
    preview.hidden = !view.noteOpen;
    if (!alwaysShowNotes) {
      const marker = rowButton("note-marker", "note");
      marker.title = view.noteOpen ? t("hideNote") : t("showNote");
      marker.setAttribute("aria-expanded", String(view.noteOpen));
      row.append(marker);
    }
    row.append(preview);
  }
  return {row, preview, more};
}

function renderTree(tabs) {
  if (isDragging()) return;
  const tree = $("tree");
  const now = Date.now();
  const hadFocus = tree.contains(document.activeElement);
  const previousById = tabsById;
  lastTree = tabs;
  visibleTabs = [];
  orderedTabs = [];
  treeItems = [];
  const byId = new Map(tabs.map(tab => [tab.id, tab]));
  tabsById = byId;
  const usedGroups = new Set(tabs.map(tab => tab.groupId));
  groupsById = new Map(tabGroups.filter(group => usedGroups.has(group.id)).map(group => [groupRowId(group), group]));
  const firstUnpinnedIndex = tabs.findIndex(tab => !tab.pinned);
  firstUnpinnedId = tabs[firstUnpinnedIndex]?.id;
  lastPinnedId = (firstUnpinnedIndex >= 0 ? tabs[firstUnpinnedIndex - 1] : tabs.at(-1))?.id;
  for (const id of siteIcons.keys()) {
    if (!byId.has(id)) siteIcons.delete(id);
  }
  for (const id of selection) {
    if (!byId.has(id)) selection.delete(id);
  }
  for (const id of expandedNotes) {
    if (!(byId.get(id) ?? groupsById.get(id))?.note) expandedNotes.delete(id);
  }
  for (const [id, cached] of rowCache) {
    if (!byId.has(id) && !groupsById.has(id)) {
      cached.entry.remove();
      rowCache.delete(id);
    }
  }
  const children = new Map();
  for (const tab of tabs) {
    const siblings = children.get(tab.parentId) ?? [];
    siblings.push(tab);
    children.set(tab.parentId, siblings);
  }

  const counts = new Map();
  function descendantCount(id) {
    if (counts.has(id)) return counts.get(id);
    let count = 0;
    for (const node of children.get(id) ?? []) count += 1 + descendantCount(node.id);
    counts.set(id, count);
    return count;
  }

  const filter = $("filter").value.trim().toLowerCase();
  renderedFilter = filter;
  const folded = SearchMatch.fold(filter);
  const finds = text => SearchMatch.fold(text).includes(folded);
  const matches = new Set();
  foundTabs = new Set();
  if (filter) {
    for (const tab of tabs) {
      if (!finds(`${tab.title} ${(tab.label && tab.pageTitle) || ""} ${tab.url} ${tab.note ?? ""}`)) continue;
      foundTabs.add(tab.id);
      includeBranch(matches, tab.id, byId);
    }
    // A group found by its name or note shows all of its tabs.
    for (const group of groupsById.values()) {
      if (!finds(`${groupName(group)} ${group.note}`)) continue;
      for (const tab of tabs) {
        if (tab.groupId !== group.id) continue;
        foundTabs.add(tab.id);
        matches.add(tab.id);
      }
    }
  }

  function item(tab, level) {
    visibleTabs.push(tab.id);
    const branchChildren = children.get(tab.id) ?? [];
    const descendants = branchChildren.filter(child => !filter || matches.has(child.id));
    const branch = descendants.length > 0;
    const expanded = !tab.folded || !!filter;
    treeItems.push({id: tab.id, level, expandable: branch, expanded, label: tab.title, pinned: tab.pinned});
    const name = withFailure(tab, tab.pinned ? t("sidebarPinnedName", tab.title) : tab.title);
    const noteMatch = !!filter && !!tab.note && finds(tab.note);
    const noteFull = expandedNotes.has(tab.id) || (noteMatch && !collapsedSearchNotes.has(tab.id));
    const view = {
      branch,
      expanded,
      filtered: !!filter,
      count: branch ? descendantCount(tab.id) : 0,
      hidden: branch && !expanded ? descendantCount(tab.id) : 0,
      selectionMode,
      selected: selection.has(tab.id),
      closesBranch: tab.folded && branchChildren.length > 0,
      alwaysShowNotes,
      noteFull,
      noteOpen: !!tab.note && (alwaysShowNotes || noteFull),
      name: tab.discarded ? t("sidebarUnloadedName", name) : name,
      age: hasTabAge(tab) ? openedLabel(tab.openedAt) : t("tabOpeningUnknown"),
      lastViewed: lastViewedLabel(tab),
      split: splitPartnerIn(tabs, tab),
    };
    const key = JSON.stringify([
      tab.title,
      tab.url,
      tab.pinned,
      tab.discarded,
      tab.failed,
      tab.group,
      tab.openedAt,
      tab.favIconUrl,
      tab.note,
      tab.label,
      tab.pageTitle,
      audioState(tab),
      Containers.key(tab),
      tab.folded,
      view.branch,
      view.expanded,
      view.filtered,
      view.count,
      view.hidden,
      view.selectionMode,
      view.selected,
      view.closesBranch,
      view.alwaysShowNotes,
      view.noteFull,
      view.noteOpen,
      view.lastViewed,
      view.split,
    ]);
    let cached = rowCache.get(tab.id);
    if (!cached) {
      const entry = document.createElement("li");
      entry.setAttribute("role", "treeitem");
      entry.dataset.tabId = tab.id;
      cached = {entry};
      rowCache.set(tab.id, cached);
    }
    if (cached.key !== key) {
      Object.assign(cached, buildRow(tab, view, now), {key});
      const label = view.hidden
        ? t("sidebarRowWithHidden", [view.name, tp("sidebarHiddenTabs", view.hidden)])
        : view.name;
      setAttr(cached.entry, "aria-label", label);
      const description = [
        otherPageTitle(tab),
        splitDescription(view.split),
        Containers.describe(tab),
        audioDescription(tab),
        hasTabAge(tab) && view.age,
        tab.note && t("sidebarHasNote"),
      ]
        .filter(Boolean)
        .join(". ");
      setAttr(cached.entry, "aria-description", description || null);
      setAttr(cached.entry, "aria-describedby", view.noteOpen ? cached.preview.id : null);
    }
    const {entry} = cached;
    setAttr(entry, "aria-level", level);
    setAttr(entry, "aria-expanded", branch ? String(expanded) : null);
    setAttr(entry, "aria-selected", selectionMode ? String(view.selected) : null);
    setAttr(entry, "tabindex", tab.id === focusedId ? "0" : "-1");
    let group = null;
    if (branch && expanded) {
      if (!cached.group) {
        cached.group = document.createElement("ul");
        cached.group.className = "tree-branch";
        cached.group.setAttribute("role", "group");
      }
      group = cached.group;
      syncChildren(
        group,
        descendants.map(child => item(child, level + 1)),
      );
    }
    syncChildren(entry, [cached.row, group].filter(Boolean));
    return entry;
  }

  function groupItem(group, members) {
    const id = groupRowId(group);
    const name = groupName(group);
    const count = tabs.filter(tab => tab.groupId === group.id).length;
    const expanded = !group.collapsed || !!filter;
    const noteMatch = !!filter && finds(group.note);
    const noteFull = expandedNotes.has(id) || (noteMatch && !collapsedSearchNotes.has(id));
    treeItems.push({id, level: 1, expandable: true, expanded, label: name, pinned: false});
    const view = {
      name,
      count,
      expanded,
      filtered: !!filter,
      selectionMode,
      noteFull,
      noteOpen: !!group.note && (alwaysShowNotes || noteFull),
    };
    let cached = rowCache.get(id);
    if (!cached) {
      const entry = document.createElement("li");
      entry.className = "tab-group";
      entry.setAttribute("role", "treeitem");
      entry.setAttribute("aria-level", "1");
      entry.dataset.groupId = id;
      const list = document.createElement("ul");
      list.className = "group-tabs";
      list.setAttribute("role", "group");
      cached = {entry, group: list};
      rowCache.set(id, cached);
    }
    const key = JSON.stringify([group, view, alwaysShowNotes]);
    if (cached.key !== key) {
      Object.assign(cached, buildGroupRow(group, view), {key});
      setAttr(cached.entry, "data-group-color", group.color);
      setAttr(cached.entry, "aria-expanded", String(expanded));
      setAttr(cached.entry, "aria-label", t("sidebarGroupLabel", [name, tp("paletteTabCount", count)]));
      setAttr(cached.entry, "aria-description", group.note ? t("sidebarHasNote") : null);
      setAttr(cached.entry, "aria-describedby", view.noteOpen ? cached.preview.id : null);
    }
    setAttr(cached.entry, "tabindex", id === focusedId ? "0" : "-1");
    if (expanded) {
      syncChildren(
        cached.group,
        members.map(tab => item(tab, 2)),
      );
    }
    syncChildren(cached.entry, expanded ? [cached.row, cached.group] : [cached.row]);
    return cached.entry;
  }

  // The top level: tabs without a group, and each group at the place of its first tab.
  function topLevel(shown) {
    const members = Map.groupBy(shown, tab => groupsById.get(groupRowId({id: tab.groupId})));
    const placed = new Set();
    return shown.flatMap(tab => {
      const group = groupsById.get(groupRowId({id: tab.groupId}));
      if (!group) return [item(tab, 1)];
      if (placed.has(group)) return [];
      placed.add(group);
      return [groupItem(group, members.get(group))];
    });
  }

  const roots = children.get(null) ?? [];
  function collect(tab) {
    orderedTabs.push(tab);
    (children.get(tab.id) ?? []).forEach(collect);
  }
  roots.forEach(collect);
  syncChildren(tree, topLevel(roots.filter(tab => !filter || matches.has(tab.id))));

  const visible = new Set(treeItems.map(row => row.id));
  if (!visible.has(focusedId)) {
    let fallback;
    for (let id = focusedId; id && !fallback; id = (byId.get(id) ?? previousById.get(id))?.parentId) {
      if (visible.has(id)) fallback = id;
    }
    const lost = byId.get(focusedId) ?? previousById.get(focusedId);
    if (!fallback && visible.has(groupRowId({id: lost?.groupId}))) fallback = groupRowId({id: lost.groupId});
    const active = tabs.find(tab => tab.active)?.id;
    setFocusedRow(fallback ?? rowHolding(active) ?? treeItems[0]?.id);
  }
  renderPinnedTabs(tabs);
  updateActiveRows(tabs);
  selectionChanged();
  updateNoteButtons();
  if (hadFocus && !tree.contains(document.activeElement)) {
    rowCache.get(focusedId)?.entry.focus({preventScroll: true});
  }
  if (byId.has(reopenedRow)) {
    if (tree.contains(document.activeElement)) focusRow(rowHolding(reopenedRow));
    reopenedRow = undefined;
  }
  refreshDropTarget();
}

async function render() {
  if (windowId === undefined) return;
  const revision = ++viewRevision;
  const [tree, contexts, groups] = await Promise.all([
    call("tree.get", {appearance: true}),
    call("context.list"),
    call("group.list"),
  ]);
  if (revision !== viewRevision) return;
  const current = contexts.find(context => context.windowId === windowId);
  moveTargets = sortContexts(contexts, uiLanguage).filter(context => context.id !== current?.id);
  savedContextId = current?.id ?? null;
  savedContextNote = current?.note ?? "";
  savedContextDrops = current?.drops ?? [];
  savedContextOlder = current?.older === true;
  savedContextArchive = current?.archive ?? null;
  $("older-window").hidden = !current?.older;
  const contextName = current?.name ?? "";
  if (savedContextName !== contextName) {
    savedContextName = contextName;
    if (!renaming) $("name").value = contextName;
    showContextName();
    browser.sidebarAction.setTitle({windowId, title: plainText(contextName) || null}).catch(error => {
      console.error("Context Tree: could not update the sidebar title", error);
      titleRefused = true;
      layoutHeader();
    });
  }
  updateSaveButtons();
  refreshTree(tree, groups);
  statusLine.rendered(statusLineSubject(tree, contextName, groups));
  if (renderError !== undefined && $("status").textContent === renderError) statusLine.clear();
  renderError = undefined;
}

// Coalesces bursts of tab events. Each event waits 80 ms for quiet, but a continuous burst
// (such as restoring hundreds of tabs) still renders at least every 300 ms.
let refreshDeadline;
// A failed refresh says so until a later refresh works.
let renderError;
function scheduleRender() {
  clearTimeout(refreshTimer);
  const now = Date.now();
  refreshDeadline ??= now + 300;
  refreshTimer = setTimeout(
    () => {
      refreshDeadline = undefined;
      render().catch(error => {
        showStatus(error.message, "notice");
        renderError = error.message;
      });
    },
    Math.max(0, Math.min(80, refreshDeadline - now)),
  );
}

let shownContextNote = "";
function updateContextNote() {
  const button = $("context-note");
  const view = $("context-note-view");
  const hasNote = Boolean(savedContextId && savedContextNote);
  const shown = contextNoteShown();
  if (shown && shownContextNote !== savedContextNote) {
    $("context-note-text").replaceChildren(noteText(savedContextNote, true));
    shownContextNote = savedContextNote;
  }
  const buttonHadFocus = document.activeElement === button;
  const viewHadFocus = view.contains(document.activeElement);
  view.hidden = !shown;
  // Like a tab's note icon, the button goes away while every note shows. The pencil beside the note edits it.
  button.hidden = noteButtonHidden();
  if (viewHadFocus && !shown) button.focus();
  else if (buttonHadFocus && button.hidden && shown) $("edit-context-note").focus();
  button.disabled = windowId === undefined || savingContext || !savedContextId;
  button.classList.toggle("has-note", hasNote);
  const label = !hasNote
    ? t("sidebarAddContextNote")
    : shown
      ? t("sidebarHideContextNote")
      : t("sidebarShowContextNote");
  button.setAttribute("aria-label", label);
  button.title = hasNote && !shown ? `${label}\n${savedContextNote}` : label;
  if (hasNote) button.setAttribute("aria-expanded", String(shown));
  else button.removeAttribute("aria-expanded");
  $("edit-context-note").disabled = button.disabled;
}

function noteButtonHidden() {
  return (toolbarHasName() && renaming) || (alwaysShowNotes && Boolean(savedContextId && savedContextNote));
}

function updateSaveButtons() {
  const unavailable = windowId === undefined || savingContext;
  $("save").disabled = unavailable || !$("name").value.trim();
  $("park").disabled = unavailable;
  $("rename").disabled = unavailable;
  updateContextNote();
}

function showContextName() {
  const heading = $("context-name");
  heading.textContent = savedContextName || t("sidebarUnnamedWindow");
  heading.title = savedContextName ?? "";
  heading.classList.toggle("unnamed", !savedContextName);
  const label = savedContextName ? t("sidebarRenameContext") : t("sidebarNamePlaceholder");
  $("rename").title = label;
  $("rename").setAttribute("aria-label", label);
  updateSaveButtons();
  layoutHeader();
}

// Firefox's new sidebar ignores the title we set before 161, and in 160 another extension's sidebar title can replace
// ours. The old sidebar style shows it in every version, but extensions cannot tell which style is on.
async function firefoxShowsSidebarTitle() {
  try {
    const info = await browser.runtime.getBrowserInfo?.();
    return Number.parseInt(info?.version, 10) >= 161;
  } catch {
    return false;
  }
}

function toolbarHasName() {
  return firefoxShowsName && !titleRefused && Boolean(savedContextName);
}

// When Firefox's header shows a named context's name, ours is out of view and rename and park sit beside the search.
// An unnamed window keeps its row, since Firefox's header then just says "Context Tree".
function layoutHeader() {
  const inToolbar = toolbarHasName();
  const focused = document.activeElement;
  const buttons = [$("rename"), $("context-note"), $("park")];
  const place = inToolbar ? $("toolbar") : $("context-view");
  if (buttons[0].parentElement !== place) {
    for (const button of buttons) place.insertBefore(button, inToolbar ? $("select-mode") : null);
    if (buttons.includes(focused)) focused.focus();
  }
  $("sidebar-header").classList.toggle("name-in-firefox", inToolbar);
  for (const button of buttons) {
    button.hidden = button.id === "context-note" ? noteButtonHidden() : inToolbar && renaming;
    button.classList.toggle("quiet", !inToolbar);
  }
}

let contextNameDraft;
let typedContextName;
// Switches the header between the context name and its edit field.
function setRenaming(on, park = false) {
  if (on && (windowId === undefined || savingContext)) return;
  const hadFocus = $("name-form").contains(document.activeElement);
  const wasParking = parkingUnnamed;
  clearNameProblem();
  const parkHint = t("paletteParkUnnamedPreview");
  if (parkingUnnamed && $("status").textContent === parkHint) statusLine.clear();
  renaming = on;
  parkingUnnamed = on && park;
  // The button that parks takes the place of the Park button that opened the step, so a second click cannot cancel it.
  $("name-form").insertBefore($("save"), parkingUnnamed ? null : $("cancel-rename"));
  $("save").setAttribute("aria-label", parkingUnnamed ? t("parkContext") : t("sidebarSaveName"));
  $("save").title = parkingUnnamed ? t("sidebarParkNameTitle") : t("sidebarSaveNameTitle");
  $("save")
    .querySelector("path")
    ?.setAttribute("d", parkingUnnamed ? $("park").querySelector("path").getAttribute("d") : SAVE_ICON);
  if (parkingUnnamed) showStatus(parkHint, "notice");
  $("context-view").hidden = on;
  $("name-form").hidden = !on;
  $("name-draft").hidden = true;
  if (on) {
    const key = park
      ? `park:window:${windowId}`
      : savedContextId
        ? `name:context:${savedContextId}`
        : `name:window:${windowId}`;
    contextNameDraft = openDraft(key, savedContextName ?? "");
    typedContextName = editDraft($("name"), $("name-draft"), contextNameDraft, () => {
      $("name").select();
      updateSaveButtons();
    });
  } else {
    $("name").value = savedContextName ?? "";
  }
  updateSaveButtons();
  layoutHeader();
  if (on) {
    $("name").focus();
    $("name").select();
  } else if (hadFocus) {
    $(wasParking ? "park" : "rename").focus();
  }
}

// Like the palette, a name in use is rejected before the park question. The field's maxlength keeps names to 80.
let nameProblemShown = false;
function nameInUse(name) {
  const lower = name.toLowerCase();
  return moveTargets.some(context => context.name.toLowerCase() === lower);
}

function clearNameProblem() {
  if (nameProblemShown && parkingUnnamed) showStatus(t("paletteParkUnnamedPreview"), "notice");
  else if (nameProblemShown) statusLine.clear();
  nameProblemShown = false;
}

function showStillOpen(name, isArchive = false) {
  if (isArchive) return showNamedStatus(name, mark => t("windowStillOpenArchive", mark), "", "notice");
  showNamedStatus(name, mark => t("windowStillOpen", mark), t("windowStillOpenHint"), "notice");
}

// Tabs of a reopened context whose container was deleted in Firefox opened without one.
async function showLostContainers() {
  const {tabs} = await call("container.lost");
  if (tabs) showStatus(tp("containersLost", tabs), "notice");
}
const showContainerError = error => console.error("Context Tree: could not read the containers", error);
function showContainers() {
  renderPinnedTabs(lastTree);
  renderTree(lastTree);
}

// Asks before parking in the same dialog and words as the palette. `explains`: also what parking does.
function confirmPark(name, explains) {
  const dialog = $("park-dialog");
  showNamed($("park-title"), t("paletteParkTitle", "{0}"), name);
  showParkLoss($("park-loss"), savedContextDrops, savedContextOlder, () => openMissingTabs(dialog));
  $("park-description").hidden = !explains;
  dialog.returnValue = "";
  return new Promise(resolve => {
    dialog.onclose = () => resolve(dialog.returnValue === "park");
    dialog.showModal();
    // In the sidebar panel Firefox showed no focus ring on the autofocused Cancel button, so focus it again with one.
    document.activeElement?.blur?.();
    dialog.querySelector("button[autofocus]")?.focus({focusVisible: true});
  });
}

async function saveContext(closing) {
  const name = renaming ? $("name").value.trim() : savedContextName;
  if (!name || savingContext) return;
  if (renaming && nameInUse(name)) {
    showNamedStatus(name, mark => t("paletteNameInUse", mark), "", "notice");
    nameProblemShown = true;
    $("name").focus();
    return;
  }
  savingContext = true;
  const ask = closing && (await ParkConfirmPreference.load().catch(() => true));
  if ((ask || (closing && savedContextDrops.length)) && !(await confirmPark(name, ask))) {
    savingContext = false;
    updateSaveButtons();
    $(renaming ? "name" : "park").focus();
    return;
  }
  updateSaveButtons();
  let saved = false;
  let isStale = false;
  await action(async () => {
    try {
      const agreed = closing ? parkLossParams(savedContextDrops) : {};
      const save = async () => {
        if (closing || !savedContextId) return await call(closing ? "context.park" : "context.bind", {name, ...agreed});
        await call("context.rename", {contextId: savedContextId, name});
        return {saved: true};
      };
      const result = await (renaming ? contextNameDraft.saving(save) : save());
      saved = result.saved;
      if (saved) showNamedStatus(name, mark => (closing ? t("contextParked", mark) : t("sidebarSaved", mark)));
    } catch (error) {
      isStale = error.code === "savedTabsNotOpen";
      if (!closing || error.code !== "windowNotClosed") throw error;
      saved = true;
      showStillOpen(name);
    }
  });
  savingContext = false;
  if (saved && renaming) setRenaming(false);
  updateSaveButtons();
  // The dialog gave the focus back while the button was disabled.
  if (closing && !saved && document.activeElement === document.body) $(renaming ? "name" : "park").focus();
  if (isStale && (await refreshDrops())) await saveContext(closing);
}

$("name").oninput = () => {
  clearNameProblem();
  typedContextName();
  updateSaveButtons();
};
$("name-form").onsubmit = event => {
  event.preventDefault();
  void saveContext(parkingUnnamed);
};
$("name-form").onkeydown = event => {
  if (event.key !== "Escape" || event.isComposing) return;
  event.preventDefault();
  setRenaming(false);
};
$("cancel-rename").onclick = () => {
  contextNameDraft.cancel();
  setRenaming(false);
};
$("rename").onclick = () => setRenaming(true);
$("context-note").onclick = () => (savedContextNote ? toggleContextNote() : editContextNote());
$("edit-context-note").onclick = () => editContextNote();
$("context-note-text").onclick = followNoteLink;
$("context-note-text").onauxclick = followNoteLink;
$("context-name").ondblclick = () => setRenaming(true);
$("park").onclick = () => (savedContextName ? void saveContext(true) : setRenaming(true, true));
$("filter").oninput = () => {
  $("clear-filter").hidden = !$("filter").value;
  collapsedSearchNotes.clear();
  scheduleRender();
};
$("filter").onkeydown = event => {
  if (event.isComposing) return;
  if (event.key === "ArrowDown" && focusedId) {
    event.preventDefault();
    focusRow(focusedId);
  }
  if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || !$("filter").value) return;
  if (event.key === "Escape") {
    event.preventDefault();
    $("clear-filter").onclick();
  } else if (event.key === "Enter") {
    event.preventDefault();
    if (!event.repeat) openFirstFound();
  }
};
function openFirstFound() {
  // The tree can still show the results for earlier text.
  if ($("filter").value.trim().toLowerCase() !== renderedFilter) renderTree(lastTree);
  const id = visibleTabs.find(tab => foundTabs.has(tab));
  if (id) void action(() => call("tab.focus", {tabId: id}));
}
$("clear-filter").onclick = () => {
  $("filter").value = "";
  $("filter").oninput();
  $("filter").focus();
};
$("clear-filter").hidden = !$("filter").value;
$("filter-key").title = t("sidebarSearchKeyTitle", shortcutText(pageKey("search", isMac), isMac));
$("filter").setAttribute("aria-keyshortcuts", `/ ${pageKey("search", isMac)}`);
// "/" and the search key focus the search field, and the undo key brings back what the last action closed. A dialog or
// menu keeps all of them, and a text field "/" and undo.
window.addEventListener(
  "keydown",
  event => {
    const shortcut = shortcutFromEvent(event);
    const slash = event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing;
    const undo = shortcut === pageKey("undo", isMac);
    if (!slash && !undo && shortcut !== pageKey("search", isMac)) return;
    if (event.target?.closest?.("[role='menu']") || document.querySelector("dialog[open]")) return;
    if ((slash || undo) && event.target?.closest?.("input, textarea, select, [contenteditable]")) return;
    const {closed} = lastAction;
    if (undo && !closed) return;
    event.preventDefault();
    event.stopPropagation();
    if (undo) {
      if (!event.repeat) void action(() => undoClose(closed));
      return;
    }
    $("filter").focus();
    $("filter").select();
  },
  true,
);
$("open-commands").onclick = () => {
  openPalette(windowId, "all").catch(error => {
    showStatus(error.message, "notice");
  });
};
async function applyTabAgePreference() {
  treeElement.classList.toggle("hide-tab-age", !(await TabAgePreference.load()));
}
const showTabAgeError = error => console.error("Context Tree: could not read the tab age setting", error);
applyTabAgePreference().catch(showTabAgeError);
browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[TabAgePreference.key]) applyTabAgePreference().catch(showTabAgeError);
});
// Another width or text size wraps notes into more or fewer lines. The buttons wait for the next frame, because they
// change the size of the tree again.
let notesResize;
// Turning the setting either way starts every note closed, so "Hide all notes" hides them all.
async function applyNotesPreference() {
  const shown = await AlwaysShowNotesPreference.load();
  if (shown === alwaysShowNotes) return;
  alwaysShowNotes = shown;
  expandedNotes.clear();
  collapsedSearchNotes.clear();
  openContextNote = null;
  updateContextNote();
  notesResize?.disconnect();
  if (shown) {
    notesResize ??= new ResizeObserver(() => requestAnimationFrame(updateNoteButtons));
    notesResize.observe(treeElement);
  }
  renderTree(lastTree);
}
const showNotesError = error => console.error("Context Tree: could not read the notes setting", error);
const notesReady = applyNotesPreference().catch(showNotesError);
browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[AlwaysShowNotesPreference.key]) applyNotesPreference().catch(showNotesError);
});
async function applyAppearancePreferences() {
  const [density, dividers, foldButton] = await Promise.all([
    SidebarDensityPreference.load(),
    TabDividersPreference.load(),
    FoldButtonPreference.load(),
  ]);
  treeElement.dataset.density = density;
  treeElement.classList.toggle("tab-dividers", dividers);
  treeElement.dataset.foldButton = foldButton;
}
const showAppearanceError = error => console.error("Context Tree: could not read the sidebar appearance", error);
const appearanceReady = applyAppearancePreferences().catch(showAppearanceError);
browser.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if ([SidebarDensityPreference, TabDividersPreference, FoldButtonPreference].some(({key}) => changes[key])) {
    applyAppearancePreferences().catch(showAppearanceError);
  }
});
async function applyClickFoldsPreference() {
  clickFolds = await ClickFoldsPreference.load();
  updateActiveRows(lastTree);
}
const showClickFoldsError = error => console.error("Context Tree: could not read the click setting", error);
applyClickFoldsPreference().catch(showClickFoldsError);
browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[ClickFoldsPreference.key]) applyClickFoldsPreference().catch(showClickFoldsError);
});
// Saving the context in another window makes this one older, without a change in this window's tabs.
browser.storage.onChanged.addListener((changes, area) => {
  const {oldValue, newValue} = (area === "local" && changes["contexts.v1"]) || {};
  if (oldValue?.[savedContextId]?.window?.name !== newValue?.[savedContextId]?.window?.name) scheduleRender();
});
// The background announces every write of a tab's metadata (name, note, parent, folding), whichever page made it.
browser.runtime.onMessage.addListener(message => {
  if (lastTree.some(tab => tab.tabId === message?.tabNodeChanged)) scheduleRender();
  if (windowId !== undefined && message?.windowStillOpen === windowId) showStillOpen(message.name, message.isArchive);
  if (savingContext && message?.waitingForTabs === windowId) showStatus(t("waitingForTabs"));
  if (windowId !== undefined && message?.containersLost === windowId) showLostContainers().catch(showContainerError);
});
for (const event of [
  browser.tabs.onRemoved,
  browser.tabs.onAttached,
  browser.tabs.onDetached,
  browser.windows.onRemoved,
]) {
  event.addListener(scheduleRender);
}
// storage.session has only drafts, which change with every typed letter.
browser.storage.onChanged.addListener((_changes, area) => {
  if (area !== "session") scheduleRender();
});
// Events from other windows cannot change this window's tree.
browser.tabs.onCreated.addListener(tab => {
  if (tab.windowId === windowId) scheduleRender();
});
browser.tabs.onActivated.addListener(info => {
  if (info.windowId === windowId) scheduleRender();
});
browser.tabs.onMoved.addListener((_tabId, info) => {
  if (info.windowId === windowId) scheduleRender();
});
for (const event of ["onCreated", "onMoved", "onRemoved", "onUpdated"]) {
  browser.tabGroups[event].addListener(group => {
    if (group.windowId === windowId) scheduleRender();
  });
}
// The header starts in the layout that always shows the name, so a slow or failed version check changes nothing.
firefoxShowsSidebarTitle().then(showsName => {
  if (!showsName) return;
  firefoxShowsName = true;
  layoutHeader();
});
Containers.watch(showContainers);
Containers.load().then(showContainers).catch(showContainerError);
browser.windows.getCurrent().then(async win => {
  // They change the height of the rows, and the list opens at the current tab.
  await Promise.all([notesReady, appearanceReady]);
  windowId = win.id;
  $("new-tab").disabled = false;
  scheduleRender();
  showLostContainers().catch(showContainerError);
  // Only properties the tree or its menu displays. Loading status and attention changes are ignored.
  // Firefox rejects unknown property names, so keep this list to tabs.UpdatePropertyName values.
  const filter = {
    windowId,
    properties: [
      ...["title", "url", "favIconUrl", "pinned", "discarded", "hidden", "mutedInfo", "audible", "groupId"],
      // Since Firefox 149.
      ...("SPLIT_VIEW_ID_NONE" in browser.tabs ? ["splitViewId"] : []),
    ],
  };
  try {
    browser.tabs.onUpdated.addListener(scheduleRender, filter);
  } catch (error) {
    console.error("Context Tree: falling back to an unfiltered tabs.onUpdated listener", error);
    browser.tabs.onUpdated.addListener((_tabId, _change, tab) => {
      if (tab.windowId === windowId) scheduleRender();
    });
  }
});
