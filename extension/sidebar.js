"use strict";

const $ = id => document.getElementById(id);
let windowId;
let refreshTimer;
let viewRevision = 0;
let savedContextId;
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
  const named = part("status-name", name);
  named.title = name;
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

async function action(callback) {
  statusLine.clear();
  try {
    await callback();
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
let firstUnpinnedId;
let lastPinnedId;
// Visible rows in display order for keyboard navigation (see tree-nav.js).
let treeItems = [];
// The row that owns the tree's roving tabindex.
let focusedId;
let typeaheadBuffer = "";
let typeaheadTimer;
let orderedTabs = [];
let visibleTabs = [];
let moveTargets = [];
let requestedMove = [];
let moveMatches = [];
let moveActive = 0;
const selection = new Set();
let selectionAnchor;
const rangeAdditions = new Set();
const expandedNotes = new Set();
const collapsedSearchNotes = new Set();
let alwaysShowNotes = false;
let restoreMenuFocus;
let draggedTabId;
let dropTargetRow;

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
  const allVisible = visibleTabs.length && visibleTabs.every(id => selection.has(id));
  $("select-visible").textContent = allVisible ? t("sidebarDeselectVisible") : t("sidebarSelectVisible");
  $("select-visible").disabled = !visibleTabs.length;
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
  const {closed} = await call("tab.close", {tabIds, includeFoldedBranches: true, includeDescendants});
  showStatus(tp("sidebarClosedTabs", closed));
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

async function muteTabs(tabs, muted) {
  const {changed} = await call("tab.mute", {tabIds: tabs.map(tab => tab.id), muted});
  showStatus(muted ? tp("sidebarMutedTabs", changed) : tp("sidebarUnmutedTabs", changed));
}

function showMoveDialog(tabs, includeDescendants = false) {
  if (!tabs.length) return;
  requestedMove = tabs.map(tab => tab.id);
  $("move-search").value = "";
  $("move-children").checked = includeDescendants;
  showMoveTitle();
  renderMoveDestinations();
  $("move-dialog").showModal();
  $("move-search").focus();
}

function showMoveTitle() {
  $("move-title").textContent = $("move-children").checked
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
    tabIds: requestedMove,
    includeDescendants: $("move-children").checked,
  };
  $("move-dialog").close();
  action(async () => {
    const {moved} = await call("tab.move", params);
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
renderKeyCaps($("move-children-key"), isMac ? ["⌥", "D"] : ["Alt", "D"]);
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
    commitMove();
  } else if (event.key === "Escape") {
    event.preventDefault();
    $("move-dialog").close();
  }
};
$("move-dialog").onkeydown = event => {
  if (event.isComposing) return;
  if (event.altKey && !event.ctrlKey && !event.metaKey && event.code === "KeyD") {
    event.preventDefault();
    if (!event.repeat) {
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

function editNote(tab) {
  noteTarget = {type: "tab", tabId: tab.id};
  $("note-title").textContent = t("tabNote");
  const input = $("tab-note");
  input.value = tab.note ?? "";
  $("note-status").textContent = "";
  $("note-dialog").showModal();
  input.focus();
}

function editContextNote() {
  if (!savedContextId) return;
  noteTarget = {type: "context", contextId: savedContextId};
  $("note-title").textContent = t("contextNote");
  const input = $("tab-note");
  input.value = savedContextNote;
  $("note-status").textContent = "";
  $("note-dialog").showModal();
  input.focus();
}

renderKeyCaps($("save-note-key"), isMac ? ["⌘", "↵"] : ["Ctrl", "↵"]);
$("cancel-note").onclick = () => $("note-dialog").close();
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
    if (isContext) {
      await call("context.note.set", {contextId: noteTarget.contextId, note: $("tab-note").value});
    } else {
      await call("tab.note.set", {tabId: noteTarget.tabId, note: $("tab-note").value});
    }
    dialog.close();
    await action(async () => {
      showStatus(isContext ? t("sidebarContextNoteSaved") : t("sidebarNoteSaved"));
    });
  } catch (error) {
    $("note-status").textContent = error.message;
  } finally {
    button.disabled = $("cancel-note").disabled = false;
  }
}

let nameTarget;
// The field's value when the dialog opened.
let nameTabValue = "";

function editTabName(tab) {
  nameTarget = tab;
  const input = $("tab-name");
  input.value = tab.title;
  nameTabValue = input.value;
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
    const before = (tab.group ? tab.pageTitle : tab.label) || null;
    const unchanged = name === nameTabValue && !groupPageOutdated(tab);
    const named = unchanged ? before : (await call("tab.name.set", {tabId: tab.id, name}))?.name || null;
    $("tab-name-dialog").close();
    await action(async () => {
      // A tab that keeps the name it had, or keeps having none, has nothing to report.
      if (named === before) return;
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

$("cancel-tab-name").onclick = () => $("tab-name-dialog").close();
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

function toggleNote(tab) {
  const entry = rowCache.get(tab.id);
  const open = entry?.preview ? !entry.preview.hidden : false;
  if (open) {
    expandedNotes.delete(tab.id);
    if (renderedFilter) collapsedSearchNotes.add(tab.id);
  } else {
    expandedNotes.add(tab.id);
    collapsedSearchNotes.delete(tab.id);
  }
  renderTree(lastTree);
}

function openTabMenu(event, tab, anchor, restoreFocus = () => focusRow(tab.id)) {
  event.preventDefault();
  const menu = $("tab-menu");
  restoreMenuFocus = restoreFocus;
  const tabs = selection.has(tab.id) ? orderedTabs.filter(item => selection.has(item.id)) : [tab];
  const multiple = tabs.length > 1;
  const isBranch = orderedTabs.some(item => item.parentId === tab.id);
  const sections = sidebarTabMenuSections(
    {
      tab,
      tabs,
      multiple,
      isBranch,
      noteShown: rowCache.get(tab.id)?.preview?.hidden === false,
      alwaysShowNotes,
      selected: selection.has(tab.id),
    },
    {
      newTabBelow: target => call("tab.open", {url: "about:newtab", afterId: target.id}),
      newChildTab: target => call("tab.open", {url: "about:newtab", parentId: target.id}),
      reload: target => reloadTabs(target),
      mute: (target, muted) => muteTabs(target, muted),
      pin: (target, pinned) => call("tab.pin", {tabId: target.id, pinned}),
      unload: target => unloadTabs(target),
      duplicate: target => call("tab.duplicate", {tabIds: target.map(item => item.id)}),
      note: target => editNote(target),
      rename: target => editTabName(target),
      toggleNote: target => toggleNote(target),
      move: (target, includeDescendants) => showMoveDialog(target, includeDescendants),
      copy: (target, markdown) => copyTabs(target, markdown),
      toggleSelected: target => {
        setSelectionMode(true);
        toggleTab(target.id);
      },
      close: target => closeTabs(target),
      closeBranch: target => closeTabs([target], true),
      reopenClosedTab: () => call("tab.closed.restore", {latest: true}),
    },
  );
  menu.replaceChildren(
    ...sections.flatMap((items, index) => [
      ...(index ? [document.createElement("hr")] : []),
      ...items.map(({id, icon, label, run, enabled}) => {
        const button = document.createElement("button");
        button.type = "button";
        button.setAttribute("role", "menuitem");
        if (icon) button.dataset.icon = icon;
        if (id === "close" || id === "close-branch") button.dataset.danger = "true";
        button.textContent = label;
        button.disabled = !enabled;
        button.onclick = () => {
          closeTabMenu(true);
          return action(run);
        };
        return button;
      }),
    ]),
  );
  menu.hidden = false;
  menu.style.maxHeight = "";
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
  const items = [...$("tab-menu").querySelectorAll("button:not(:disabled)")];
  if (!items.length) return;
  const index = items.indexOf(document.activeElement);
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
$("select-visible").onclick = () => {
  rangeAdditions.clear();
  const allVisible = visibleTabs.every(id => selection.has(id));
  for (const id of visibleTabs) {
    if (allVisible) selection.delete(id);
    else selection.add(id);
  }
  selectionAnchor = [...selection].at(-1);
  renderTree(lastTree);
};
$("copy-url-selected").onclick = () => action(() => copyTabs(selectedTabs(), false));
$("copy-selected").onclick = () => action(() => copyTabs(selectedTabs(), true));
$("close-selected").onclick = () => action(() => closeTabs(selectedTabs()));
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

  if (typeof tab.favIconUrl === "string" && /^(https?:|data:image\/|moz-extension:)/i.test(tab.favIconUrl)) {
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

function hasDragType(dataTransfer, type) {
  const types = dataTransfer?.types;
  if (!types) return false;
  return typeof types.includes === "function" ? types.includes(type) : Array.from(types).includes(type);
}

function parseDragData(dataTransfer) {
  const raw = dataTransfer?.getData?.(TAB_DRAG_TYPE);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && Number.isInteger(parsed.windowId) && typeof parsed.tabId === "string" && parsed.tabId) {
      return parsed;
    }
  } catch {}
  return null;
}

function setDropTarget(row, position) {
  if (dropTargetRow !== row) dropTargetRow?.removeAttribute("data-drop-target");
  dropTargetRow = row;
  if (row && row.dataset.dropTarget !== position) row.dataset.dropTarget = position;
}

function endTabDrag() {
  if (draggedTabId === undefined) return;
  draggedTabId = undefined;
  setDropTarget();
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

function dropTarget(event) {
  if (selectionMode) return {};
  const crossWindow =
    draggedTabId === undefined && Number.isInteger(windowId) && hasDragType(event.dataTransfer, TAB_DRAG_TYPE);
  if (draggedTabId === undefined && !crossWindow) return {};
  const row = event.target?.closest?.("#tree .row");
  if (!row) {
    if (!crossWindow) return {};
    if (hasDragType(event.dataTransfer, TAB_PINNED_DRAG_TYPE) && firstUnpinnedId !== undefined) return {};
    return {row: treeElement, position: "append"};
  }
  const tab = tabsById.get(row.parentElement.dataset.tabId);
  if (!tab) return {};
  const {top, height} = row.getBoundingClientRect();
  const line = row.querySelector(".tab")?.offsetHeight;
  const zone = TreeNav.dropZone(event.clientY - top, height, line && Math.min(height, line + row.clientTop * 2));
  const source = crossWindow ? {id: null, pinned: hasDragType(event.dataTransfer, TAB_PINNED_DRAG_TYPE)} : draggedTabId;
  return {row, tab, position: placement(source, tab, zone)};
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

// Moves the roving focus off a row that is about to disappear.
function focusNeighbor(id) {
  if (focusedId !== id) return;
  const index = treeItems.findIndex(item => item.id === id);
  const neighbor = treeItems[index + 1] ?? treeItems[index - 1];
  if (neighbor) setFocusedRow(neighbor.id);
}

const treeElement = $("tree");
const mainElement = treeElement.closest?.("main") ?? treeElement.parentElement;
// Rows use delegated handlers so cached rows never hold stale tab objects.
treeElement.ondragstart = event => {
  const entry = rowEntry(event.target);
  if (!entry || selectionMode || !event.target.closest(".tab, .note-preview")) return;
  const tab = tabsById.get(entry.dataset.tabId);
  if (!tab) return;
  event.dataTransfer.setData(
    TAB_DRAG_TYPE,
    JSON.stringify({windowId, tabId: entry.dataset.tabId, pinned: !!tab.pinned}),
  );
  if (tab.pinned) event.dataTransfer.setData(TAB_PINNED_DRAG_TYPE, "1");
  if (event.target.closest(".note-preview")) {
    // Show the title line, not the note text, so a drag looks the same wherever it starts.
    const title = rowCache.get(entry.dataset.tabId).row.querySelector(".tab");
    const {left, width, height} = title.getBoundingClientRect();
    event.dataTransfer.setDragImage(title, Math.min(Math.max(event.clientX - left, 0), width), height / 2);
  }
  event.dataTransfer.effectAllowed = "move";
  draggedTabId = entry.dataset.tabId;
  closeTabMenu();
};
treeElement.ondragend = endTabDrag;
function onDragOver(event) {
  const {row, position} = dropTarget(event);
  if (!position) {
    setDropTarget();
    return;
  }
  event.preventDefault();
  event.dataTransfer.dropEffect = "move";
  setDropTarget(row, position);
}
function onDragLeave(event) {
  const scope = dropTargetRow === treeElement ? mainElement : dropTargetRow;
  if (dropTargetRow && !(event.relatedTarget instanceof Node && scope?.contains(event.relatedTarget))) {
    setDropTarget();
  }
}
function onDrop(event) {
  const {tab, position} = dropTarget(event);
  if (!position) return;
  event.preventDefault();
  const localTabId = draggedTabId;
  const payload = parseDragData(event.dataTransfer);
  endTabDrag();
  setDropTarget();
  if (payload && Number.isInteger(windowId) && payload.windowId !== windowId) {
    const params = {
      windowId: payload.windowId,
      targetWindowId: windowId,
      tabIds: [payload.tabId],
      includeDescendants: true,
      ...(tab && position !== "append" ? {targetId: tab.id, position} : {}),
    };
    void action(async () => {
      const {moved} = await call("tab.move", params);
      if (savedContextName) showNamedStatus(savedContextName, mark => tp("sidebarMovedTabs", moved, mark));
      else showStatus(tp("sidebarMovedTabsUnnamed", moved));
    });
    return;
  }
  const tabId = localTabId ?? payload?.tabId;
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
}
treeElement.onmousedown = event => {
  // Row buttons are pointer shortcuts with keyboard equivalents; keep focus on the tree item.
  if (event.target.closest?.("[data-action]")) event.preventDefault();
};
treeElement.onclick = event => {
  const entry = rowEntry(event.target);
  const tab = entry && tabsById.get(entry.dataset.tabId);
  if (!tab) return;
  const command = event.target.closest("[data-action]")?.dataset.action;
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
    else void action(() => call("tab.focus", {tabId: tab.id}));
  }
};
treeElement.oncontextmenu = event => {
  const entry = rowEntry(event.target);
  const tab = entry && tabsById.get(entry.dataset.tabId);
  if (!tab || (event.target !== entry && !event.target.closest(".row"))) return;
  setFocusedRow(tab.id);
  openTabMenu(event, tab, rowCache.get(tab.id).row);
};
treeElement.onkeydown = event => {
  if (event.isComposing) return;
  const entry = rowEntry(event.target);
  if (!entry || event.target !== entry) return;
  const index = treeItems.findIndex(item => item.id === entry.dataset.tabId);
  if (index < 0) return;
  setFocusedRow(treeItems[index].id);
  // The title line, not the row: a shown note makes the row taller than its neighbours.
  const rowHeight = (rowCache.get(focusedId)?.row.querySelector(".tab")?.offsetHeight + 2 || 28) + 2;
  const command = TreeNav.keyAction(event, {
    items: treeItems,
    index,
    selectionMode,
    rtl: getComputedStyle(treeElement).direction === "rtl",
    pageSize: Math.max(1, Math.floor((treeElement.parentNode.clientHeight || window.innerHeight) / rowHeight) - 2),
  });
  if (!command) return;
  event.preventDefault();
  runTreeCommand(command, index);
};

function runTreeCommand(command, index) {
  const item = treeItems[command.index ?? index];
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
    case "exit-selection":
      setSelectionMode(false);
      renderTree(lastTree);
      break;
    case "place": {
      const target = tabsById.get(treeItems[command.target]?.id);
      if (!target || !placement(tab.id, target, command.position)) {
        showStatus(t("sidebarPinnedBoundary"));
        // No action renders after it, so the tree as shown is the state it describes.
        statusLine.rendered(statusLineSubject(lastTree, savedContextName));
        break;
      }
      void action(() => call("tab.place", {tabId: tab.id, targetId: target.id, position: command.position}));
      break;
    }
    case "typeahead": {
      clearTimeout(typeaheadTimer);
      typeaheadBuffer += command.char;
      typeaheadTimer = setTimeout(() => {
        typeaheadBuffer = "";
      }, 700);
      const match = TreeNav.typeahead(treeItems, index, typeaheadBuffer);
      if (match >= 0) focusRow(treeItems[match].id);
      break;
    }
  }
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
  for (const [id, {entry, row, group}] of rowCache) {
    setAttr(entry, "aria-current", id === active ? "true" : null);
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
  "group",
  "openedAt",
  "lastUsedAt",
  "favIconUrl",
  "note",
  "label",
  "pageTitle",
  "audible",
  "muted",
];

function refreshTree(tabs) {
  if (draggedTabId !== undefined) return;
  const sameRows =
    $("filter").value.trim().toLowerCase() === renderedFilter &&
    tabs.length === lastTree.length &&
    tabs.every((tab, index) => rowFields.every(field => tab[field] === lastTree[index][field]));
  if (!sameRows) {
    renderTree(tabs);
    return;
  }
  if (tabs.some((tab, index) => tab.active !== lastTree[index].active)) updateActiveRows(tabs);
  lastTree = tabs;
  // The tab menu also reads fields that no row shows, such as active.
  tabsById = new Map(tabs.map(tab => [tab.id, tab]));
  orderedTabs = orderedTabs.map(tab => tabsById.get(tab.id));
  selectionChanged();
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
  return [name, tab.label && tab.pageTitle && t("tabNamePageTitle", tab.pageTitle)].filter(Boolean).join(" · ");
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
    const tooltip = tabTooltip(tab);
    if (button.title !== tooltip) button.title = tooltip;
    shortcut.audio = audioIcon(tab, shortcut.audio);
    setAttr(button, "aria-description", audioDescription(tab));
    syncChildren(button, [siteIcon(tab, pinnedSiteIcons), label, shortcut.audio].filter(Boolean));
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
    row.append(twist);
  }

  const focus = document.createElement("div");
  focus.className = "tab";
  focus.title = [tabTooltip(tab, view.name), view.age, view.lastViewed].filter(Boolean).join(" · ");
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
  if (tab.note) {
    preview = document.createElement("div");
    preview.id = `note-${tab.id}`;
    preview.className = "note-preview";
    preview.textContent = tab.note;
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
  return {row, preview};
}

function renderTree(tabs) {
  if (draggedTabId !== undefined) return;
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
    if (!byId.get(id)?.note) expandedNotes.delete(id);
  }
  for (const [id, cached] of rowCache) {
    if (!byId.has(id)) {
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
  const matches = new Set();
  if (filter) {
    for (const tab of tabs) {
      if (
        `${tab.title} ${(tab.label && tab.pageTitle) || ""} ${tab.url} ${tab.note ?? ""}`.toLowerCase().includes(filter)
      )
        includeBranch(matches, tab.id, byId);
    }
  }

  function item(tab, level) {
    visibleTabs.push(tab.id);
    const branchChildren = children.get(tab.id) ?? [];
    const descendants = branchChildren.filter(child => !filter || matches.has(child.id));
    const branch = descendants.length > 0;
    const expanded = !tab.folded || !!filter;
    treeItems.push({id: tab.id, level, expandable: branch, expanded, label: tab.title, pinned: tab.pinned});
    const name = tab.pinned ? t("sidebarPinnedName", tab.title) : tab.title;
    const noteMatch = !!filter && !!tab.note && tab.note.toLowerCase().includes(filter);
    const view = {
      branch,
      expanded,
      filtered: !!filter,
      hidden: branch && !expanded ? descendantCount(tab.id) : 0,
      selectionMode,
      selected: selection.has(tab.id),
      closesBranch: tab.folded && branchChildren.length > 0,
      alwaysShowNotes,
      noteOpen:
        !!tab.note &&
        (alwaysShowNotes || expandedNotes.has(tab.id) || (noteMatch && !collapsedSearchNotes.has(tab.id))),
      name: tab.discarded ? t("sidebarUnloadedName", name) : name,
      age: hasTabAge(tab) ? openedLabel(tab.openedAt) : t("tabOpeningUnknown"),
      lastViewed: lastViewedLabel(tab),
    };
    const key = JSON.stringify([
      tab.title,
      tab.url,
      tab.pinned,
      tab.discarded,
      tab.group,
      tab.openedAt,
      tab.favIconUrl,
      tab.note,
      tab.label,
      tab.pageTitle,
      audioState(tab),
      tab.folded,
      view.branch,
      view.expanded,
      view.filtered,
      view.hidden,
      view.selectionMode,
      view.selected,
      view.closesBranch,
      view.alwaysShowNotes,
      view.noteOpen,
      view.lastViewed,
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
        tab.label && tab.pageTitle && t("tabNamePageTitle", tab.pageTitle),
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

  const roots = children.get(null) ?? [];
  function collect(tab) {
    orderedTabs.push(tab);
    (children.get(tab.id) ?? []).forEach(collect);
  }
  roots.forEach(collect);
  syncChildren(
    tree,
    roots.filter(tab => !filter || matches.has(tab.id)).map(tab => item(tab, 1)),
  );

  const visible = new Set(visibleTabs);
  if (!visible.has(focusedId)) {
    let fallback;
    for (let id = focusedId; id && !fallback; id = (byId.get(id) ?? previousById.get(id))?.parentId) {
      if (visible.has(id)) fallback = id;
    }
    const active = tabs.find(tab => tab.active)?.id;
    setFocusedRow(fallback ?? (visible.has(active) ? active : visibleTabs[0]));
  }
  renderPinnedTabs(tabs);
  updateActiveRows(tabs);
  selectionChanged();
  if (hadFocus && !tree.contains(document.activeElement)) {
    rowCache.get(focusedId)?.entry.focus({preventScroll: true});
  }
}

async function render() {
  if (windowId === undefined) return;
  const revision = ++viewRevision;
  const [tree, contexts] = await Promise.all([call("tree.get", {appearance: true}), call("context.list")]);
  if (revision !== viewRevision) return;
  const current = contexts.find(context => context.windowId === windowId);
  moveTargets = sortContexts(contexts, uiLanguage).filter(context => context.id !== current?.id);
  savedContextId = current?.id ?? null;
  savedContextNote = current?.note ?? "";
  const contextName = current?.name ?? "";
  if (savedContextName !== contextName) {
    savedContextName = contextName;
    if (!renaming) $("name").value = contextName;
    showContextName();
    browser.sidebarAction.setTitle({windowId, title: contextName || null}).catch(error => {
      console.error("Context Tree: could not update the sidebar title", error);
      titleRefused = true;
      layoutHeader();
    });
  }
  updateSaveButtons();
  refreshTree(tree);
  statusLine.rendered(statusLineSubject(tree, contextName));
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

function updateContextNoteButton() {
  const button = $("context-note");
  const hasNote = Boolean(savedContextId && savedContextNote);
  button.disabled = windowId === undefined || savingContext || !savedContextId;
  button.classList.toggle("has-note", hasNote);
  const label = hasNote ? t("sidebarEditContextNote") : t("sidebarAddContextNote");
  button.setAttribute("aria-label", label);
  button.title = hasNote ? `${label}\n${savedContextNote}` : label;
}

function updateSaveButtons() {
  const unavailable = windowId === undefined || savingContext;
  $("save").disabled = unavailable || !$("name").value.trim();
  $("park").disabled = unavailable;
  $("rename").disabled = unavailable;
  updateContextNoteButton();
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

// When Firefox's header shows a named context's name, ours is out of view and rename and park sit beside the search.
// An unnamed window keeps its row, since Firefox's header then just says "Context Tree".
function layoutHeader() {
  const inToolbar = firefoxShowsName && !titleRefused && Boolean(savedContextName);
  const focused = document.activeElement;
  const buttons = [$("rename"), $("context-note"), $("park")];
  const place = inToolbar ? $("toolbar") : $("context-view");
  if (buttons[0].parentElement !== place) {
    for (const button of buttons) place.insertBefore(button, inToolbar ? $("select-mode") : null);
    if (buttons.includes(focused)) focused.focus();
  }
  $("sidebar-header").classList.toggle("name-in-firefox", inToolbar);
  for (const button of buttons) {
    button.hidden = inToolbar && renaming;
    button.classList.toggle("quiet", !inToolbar);
  }
}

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
  $("name").value = savedContextName ?? "";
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

function showStillOpen(name) {
  showNamedStatus(name, mark => t("windowStillOpen", mark), t("windowStillOpenHint"), "notice");
}

// Asks before parking in the same dialog and words as the palette.
function confirmPark(name) {
  const dialog = $("park-dialog");
  $("park-title").textContent = t("paletteParkTitle", name);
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
  if (ask && !(await confirmPark(name))) {
    savingContext = false;
    $(renaming ? "name" : "park").focus();
    return;
  }
  updateSaveButtons();
  let saved = false;
  await action(async () => {
    try {
      const result = await call(closing ? "context.park" : "context.bind", {name});
      saved = result.saved;
      if (saved) showNamedStatus(name, mark => (closing ? t("contextParked", mark) : t("sidebarSaved", mark)));
    } catch (error) {
      if (!closing || error.code !== "windowNotClosed") throw error;
      saved = true;
      showStillOpen(name);
    }
  });
  savingContext = false;
  if (saved && renaming) setRenaming(false);
  updateSaveButtons();
}

$("name").oninput = () => {
  clearNameProblem();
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
$("cancel-rename").onclick = () => setRenaming(false);
$("rename").onclick = () => setRenaming(true);
$("context-note").onclick = () => editContextNote();
$("context-name").ondblclick = () => setRenaming(true);
$("park").onclick = () => (savedContextName ? void saveContext(true) : setRenaming(true, true));
$("filter").oninput = () => {
  $("clear-filter").hidden = !$("filter").value;
  collapsedSearchNotes.clear();
  scheduleRender();
};
$("filter").onkeydown = event => {
  if (event.key !== "ArrowDown" || event.isComposing || !focusedId) return;
  event.preventDefault();
  focusRow(focusedId);
};
$("clear-filter").onclick = () => {
  $("filter").value = "";
  $("filter").oninput();
  $("filter").focus();
};
$("clear-filter").hidden = !$("filter").value;
// "/" focuses the search field unless the user is typing or a dialog or menu is open.
window.addEventListener(
  "keydown",
  event => {
    if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
    if (event.target?.closest?.("input, textarea, select, [contenteditable], [role='menu']")) return;
    if (document.querySelector("dialog[open]")) return;
    event.preventDefault();
    event.stopPropagation();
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
// Turning the setting either way starts every note closed, so "Hide all notes" hides them all.
async function applyNotesPreference() {
  const shown = await AlwaysShowNotesPreference.load();
  if (shown === alwaysShowNotes) return;
  alwaysShowNotes = shown;
  expandedNotes.clear();
  collapsedSearchNotes.clear();
  renderTree(lastTree);
}
const showNotesError = error => console.error("Context Tree: could not read the notes setting", error);
applyNotesPreference().catch(showNotesError);
browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[AlwaysShowNotesPreference.key]) applyNotesPreference().catch(showNotesError);
});
async function applyAppearancePreferences() {
  const [density, dividers] = await Promise.all([SidebarDensityPreference.load(), TabDividersPreference.load()]);
  treeElement.dataset.density = density;
  treeElement.classList.toggle("tab-dividers", dividers);
}
const showAppearanceError = error => console.error("Context Tree: could not read the sidebar appearance", error);
applyAppearancePreferences().catch(showAppearanceError);
browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes[SidebarDensityPreference.key] || changes[TabDividersPreference.key])) {
    applyAppearancePreferences().catch(showAppearanceError);
  }
});
// The background announces every write of a tab's metadata (name, note, parent, folding), whichever page made it.
browser.runtime.onMessage.addListener(message => {
  if (lastTree.some(tab => tab.tabId === message?.tabNodeChanged)) scheduleRender();
  if (windowId !== undefined && message?.windowStillOpen === windowId) showStillOpen(message.name);
});
for (const event of [
  browser.tabs.onRemoved,
  browser.tabs.onAttached,
  browser.tabs.onDetached,
  browser.windows.onRemoved,
  browser.storage.onChanged,
]) {
  event.addListener(scheduleRender);
}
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
// The header starts in the layout that always shows the name, so a slow or failed version check changes nothing.
firefoxShowsSidebarTitle().then(showsName => {
  if (!showsName) return;
  firefoxShowsName = true;
  layoutHeader();
});
browser.windows.getCurrent().then(win => {
  windowId = win.id;
  $("new-tab").disabled = false;
  scheduleRender();
  // Only properties the tree or its menu displays. Loading status and attention changes are ignored.
  // Firefox rejects unknown property names, so keep this list to tabs.UpdatePropertyName values.
  const filter = {
    windowId,
    properties: ["title", "url", "favIconUrl", "pinned", "discarded", "hidden", "mutedInfo", "audible"],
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
