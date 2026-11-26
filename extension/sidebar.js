"use strict";

const $ = id => document.getElementById(id);
let windowId;
let refreshTimer;
let viewRevision = 0;
let savedContextName;
let savingContext = false;

async function call(method, params = {}) {
  const reply = await browser.runtime.sendMessage({v: 1, method, params: {windowId, ...params}});
  if (!reply.ok) throw new Error(reply.error);
  return reply.result;
}

async function action(callback) {
  $("status").textContent = "";
  try {
    await callback();
    await render();
  } catch (error) {
    $("status").textContent = error.message;
  }
}

let selectionMode = false;
let lastTree = [];
let renderedFilter;
const renderedRows = new Map();
const siteIcons = new Map();
let orderedTabs = [];
let visibleTabs = [];
let moveTargets = [];
let requestedMove = [];
const selection = new Set();
let selectionAnchor;
const rangeAdditions = new Set();
const expandedNotes = new Set();
const collapsedSearchNotes = new Set();
let menuAnchor;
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
  $("select-mode").textContent = on ? "Done" : "Select";
  $("selection-actions").hidden = !on;
}

function selectionChanged() {
  const count = selection.size;
  $("selection-count").textContent = count ? `${count} selected` : "No tabs selected";
  $("copy-selected").disabled = !orderedTabs.some(tab => selection.has(tab.id) && tab.url);
  $("close-selected").disabled = count === 0;
  $("move-selected").disabled = count === 0 || !moveTargets.length;
  const allVisible = visibleTabs.length && visibleTabs.every(id => selection.has(id));
  $("select-visible").textContent = allVisible ? "Deselect visible" : "Select visible";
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
  $("status").textContent = `Copied ${count} ${count === 1 ? "link" : "links"}.`;
}

async function closeTabs(tabs, includeDescendants = false) {
  const tabIds = tabs.map(tab => tab.id);
  const {closed} = await call("tab.close", {tabIds, includeFoldedBranches: true, includeDescendants});
  $("status").textContent = `Closed ${closed} ${closed === 1 ? "tab" : "tabs"}.`;
}

async function unloadTabs(tabs) {
  const {unloaded, skipped} = await call("tab.unload", {tabIds: tabs.map(tab => tab.id)});
  const note = skipped ? ` ${skipped} skipped.` : "";
  $("status").textContent = `Unloaded ${unloaded} ${unloaded === 1 ? "tab" : "tabs"}.${note}`;
}

function showMoveDialog(tabs, includeDescendants = false) {
  if (!tabs.length || !moveTargets.length) return;
  requestedMove = tabs.map(tab => tab.id);
  $("move-title").textContent = tabs.length === 1 ? "Move tab" : `Move ${tabs.length} tabs`;
  $("move-context").replaceChildren(...moveTargets.map(context => {
    const option = document.createElement("option");
    option.value = context.id;
    option.textContent = context.name;
    return option;
  }));
  $("move-children").checked = includeDescendants;
  $("move-dialog").showModal();
}

$("cancel-move").onclick = () => $("move-dialog").close();
$("move-form").onsubmit = event => {
  event.preventDefault();
  const contextId = $("move-context").value;
  const context = moveTargets.find(item => item.id === contextId);
  const params = {contextId, tabIds: requestedMove, includeDescendants: $("move-children").checked};
  $("move-dialog").close();
  action(async () => {
    const {moved} = await call("tab.move", params);
    $("status").textContent = `Moved ${moved} ${moved === 1 ? "tab" : "tabs"} to ${context?.name ?? "the context"}.`;
  });
};

let noteTabId;

function editNote(tab) {
  noteTabId = tab.id;
  const input = $("tab-note");
  input.value = tab.note ?? "";
  $("note-dialog").showModal();
  input.focus();
}

$("cancel-note").onclick = () => $("note-dialog").close();
$("note-dialog").oncancel = event => {
  if ($("save-note").disabled) event.preventDefault();
};
$("note-form").onsubmit = async event => {
  event.preventDefault();
  const button = $("save-note");
  if (button.disabled) return;
  button.disabled = $("cancel-note").disabled = true;
  const dialog = $("note-dialog");
  $("note-status").textContent = "";
  try {
    await call("tab.note.set", {tabId: noteTabId, note: $("tab-note").value});
    dialog.close();
    await action(async () => { $("status").textContent = "Tab note saved."; });
  } catch (error) {
    $("note-status").textContent = error.message;
  } finally {
    button.disabled = $("cancel-note").disabled = false;
  }
};

function closeTabMenu(restoreFocus = false) {
  const menu = $("tab-menu");
  menu.hidden = true;
  if (restoreFocus && menuAnchor) {
    $("tree").querySelector(`[data-focus-key="${CSS.escape(menuAnchor)}"]`)?.focus({preventScroll: true});
  }
  menuAnchor = undefined;
}

function openTabMenu(event, tab, anchor) {
  event.preventDefault();
  const menu = $("tab-menu");
  menuAnchor = anchor.dataset.focusKey;
  const tabs = selection.has(tab.id) ? orderedTabs.filter(item => selection.has(item.id)) : [tab];
  const multiple = tabs.length > 1;
  const hasLinks = tabs.some(item => item.url);
  const canUnload = tabs.some(item => !item.active && !item.discarded);
  const isBranch = orderedTabs.some(item => item.parentId === tab.id);
  const actions = [];
  if (multiple || !tab.folded || !isBranch) {
    actions.push([multiple ? "Close selected tabs" : "Close tab", () => closeTabs(tabs), true]);
  }
  if (isBranch) {
    actions.push(["Close branch", () => closeTabs([tab], true), true]);
  }
  actions.push(
    [tab.note ? "Edit note…" : "Add note…", () => editNote(tab), true],
    [multiple ? "Unload selected tabs" : "Unload tab", () => unloadTabs(tabs), canUnload],
    [multiple ? "Copy URLs" : "Copy URL", () => copyTabs(tabs, false), hasLinks],
    [multiple ? "Copy Markdown links" : "Copy Markdown link", () => copyTabs(tabs, true), hasLinks],
    [multiple ? "Move selected tabs to…" : "Move tab to…", () => showMoveDialog(tabs), !!moveTargets.length],
    [selection.has(tab.id) ? "Deselect tab" : "Select tab", () => {
      setSelectionMode(true);
      toggleTab(tab.id);
    }, true],
  );
  if (!multiple && isBranch) {
    actions.splice(actions.length - 1, 0, ["Move branch to…", () => showMoveDialog([tab], true), !!moveTargets.length]);
  }
  menu.replaceChildren(...actions.map(([label, run, enabled]) => {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("role", "menuitem");
    button.textContent = label;
    button.disabled = !enabled;
    button.onclick = () => {
      closeTabMenu(true);
      action(run);
    };
    return button;
  }));
  menu.hidden = false;
  const rect = anchor.getBoundingClientRect();
  const [x, y] = event.clientX || event.clientY ? [event.clientX, event.clientY] : [rect.left, rect.bottom];
  menu.style.left = Math.max(3, Math.min(x, window.innerWidth - menu.offsetWidth - 3)) + "px";
  menu.style.top = Math.max(3, Math.min(y, window.innerHeight - menu.offsetHeight - 3)) + "px";
  menu.querySelector("button").focus();
}

$("tab-menu").onkeydown = event => {
  if (event.key === "Escape" || event.key === "Tab") {
    closeTabMenu(true);
    if (event.key === "Escape") event.preventDefault();
    return;
  }
  const step = {ArrowDown: 1, ArrowUp: -1}[event.key];
  if (!step) return;
  const items = [...$("tab-menu").querySelectorAll("button:not(:disabled)")];
  const index = items.indexOf(document.activeElement);
  items[(index + step + items.length) % items.length].focus();
  event.preventDefault();
};
document.addEventListener("pointerdown", event => {
  if (!$("tab-menu").contains(event.target)) closeTabMenu();
});
window.addEventListener("resize", () => closeTabMenu());
document.addEventListener("scroll", () => closeTabMenu(), true);

$("select-mode").onclick = () => {
  setSelectionMode(!selectionMode);
  renderTree(lastTree);
};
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
$("copy-selected").onclick = () => action(() =>
  copyTabs(selectedTabs(), true));
$("close-selected").onclick = () => action(() =>
  closeTabs(selectedTabs()));
$("move-selected").onclick = () => showMoveDialog(selectedTabs());

function siteIcon(tab) {
  let hostname = "";
  try {
    hostname = new URL(tab.url).hostname.replace(/^www\./, "");
  } catch {
    // A new tab may not have a URL yet.
  }
  const cached = siteIcons.get(tab.id);
  if (cached?.hostname === hostname && cached.group === tab.group && cached.url === tab.favIconUrl) {
    return cached.icon;
  }
  const icon = document.createElement("span");
  siteIcons.set(tab.id, {icon, hostname, group: tab.group, url: tab.favIconUrl});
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

function setDropTarget(row, position) {
  if (dropTargetRow !== row) dropTargetRow?.removeAttribute("data-drop-target");
  dropTargetRow = row;
  if (row) row.dataset.dropTarget = position;
}

function endTabDrag() {
  if (draggedTabId === undefined) return;
  draggedTabId = undefined;
  setDropTarget();
  scheduleRender();
}

function bindTabDrag(button, row, tab, byId, firstUnpinned, lastPinned) {
  function dropPosition(event) {
    const source = byId.get(draggedTabId);
    if (!source || selectionMode) return null;
    for (let ancestor = tab; ancestor; ancestor = byId.get(ancestor.parentId)) {
      if (ancestor.id === source.id) return null;
    }
    const {top, height} = row.getBoundingClientRect();
    const offset = event.clientY - top;
    const edge = height / 4;
    const position = offset < edge ? "before" : offset >= height - edge ? "after" : "inside";
    if (position === "inside" || source.pinned === tab.pinned) return position;
    if (position === "before" && tab === firstUnpinned) return position;
    if (position === "after" && tab === lastPinned) return position;
    return null;
  }

  button.draggable = true;
  button.ondragstart = event => {
    event.dataTransfer.setData("application/x-context-tree-tab", tab.id);
    event.dataTransfer.effectAllowed = "move";
    draggedTabId = tab.id;
  };
  button.ondragend = endTabDrag;
  row.ondragover = event => {
    const position = dropPosition(event);
    if (!position) {
      setDropTarget();
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    setDropTarget(row, position);
  };
  row.ondragleave = event => {
    if (dropTargetRow === row && !(event.relatedTarget instanceof Node && row.contains(event.relatedTarget))) {
      setDropTarget();
    }
  };
  row.ondrop = event => {
    const position = dropPosition(event);
    if (!position) return;
    event.preventDefault();
    const tabId = draggedTabId;
    endTabDrag();
    void action(() => call("tab.place", {tabId, targetId: tab.id, position}));
  };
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
  for (const [id, {row, branch}] of renderedRows) {
    if (id === active) {
      if (!row.hasAttribute("aria-current")) row.setAttribute("aria-current", "true");
    } else {
      row.removeAttribute("aria-current");
    }
    const onPath = String(activePath.has(id));
    if (row.dataset.activePath !== onPath) row.dataset.activePath = onPath;
    if (branch && branch.dataset.activePath !== onPath) branch.dataset.activePath = onPath;
  }
}

const rowFields = ["id", "parentId", "folded", "title", "url", "pinned", "discarded", "group", "openedAt",
  "favIconUrl", "note"];

function refreshTree(tabs) {
  if (draggedTabId !== undefined) return;
  const sameRows = $("filter").value.trim().toLowerCase() === renderedFilter &&
    tabs.length === lastTree.length &&
    tabs.every((tab, index) => rowFields.every(field => tab[field] === lastTree[index][field]));
  if (!sameRows) {
    renderTree(tabs);
    return;
  }
  if (tabs.some((tab, index) => tab.active !== lastTree[index].active)) updateActiveRows(tabs);
  lastTree = tabs;
  selectionChanged();
}

function renderTree(tabs) {
  if (draggedTabId !== undefined) return;
  const tree = $("tree");
  const now = Date.now();
  lastTree = tabs;
  renderedRows.clear();
  visibleTabs = [];
  orderedTabs = [];
  const byId = new Map(tabs.map(tab => [tab.id, tab]));
  const firstUnpinnedIndex = tabs.findIndex(tab => !tab.pinned);
  const firstUnpinned = tabs[firstUnpinnedIndex];
  const lastPinned = firstUnpinned ? tabs[firstUnpinnedIndex - 1] : tabs.at(-1);
  for (const id of siteIcons.keys()) {
    if (!byId.has(id)) siteIcons.delete(id);
  }
  for (const id of selection) {
    if (!byId.has(id)) selection.delete(id);
  }
  for (const id of expandedNotes) {
    if (!byId.get(id)?.note) expandedNotes.delete(id);
  }
  const children = new Map();
  for (const tab of tabs) {
    const siblings = children.get(tab.parentId) ?? [];
    siblings.push(tab);
    children.set(tab.parentId, siblings);
  }

  function descendantCount(id) {
    const nodes = children.get(id) ?? [];
    return nodes.reduce((count, node) => count + 1 + descendantCount(node.id), 0);
  }

  const filter = $("filter").value.trim().toLowerCase();
  renderedFilter = filter;
  const matches = new Set();
  if (filter) {
    for (const tab of tabs) {
      if (`${tab.title} ${tab.url} ${tab.note ?? ""}`.toLowerCase().includes(filter)) includeBranch(matches, tab.id, byId);
    }
  }

  const buttons = new Map();
  const focused = tree.contains(document.activeElement) ? document.activeElement.dataset.focusKey : null;

  function control(className, key) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    button.dataset.focusKey = key;
    buttons.set(key, button);
    return button;
  }

  function item(tab) {
    visibleTabs.push(tab.id);
    const branchChildren = children.get(tab.id) ?? [];
    const descendants = branchChildren.filter(child => !filter || matches.has(child.id));
    const expanded = !tab.folded || !!filter;
    const entry = document.createElement("li");
    const row = document.createElement("div");
    row.className = "row";
    row.dataset.branch = String(descendants.length > 0);
    row.dataset.discarded = String(tab.discarded);
    row.dataset.group = String(tab.group);
    const rendered = {row};
    renderedRows.set(tab.id, rendered);

    if (descendants.length) {
      const branch = control("twist", `${tab.id}/branch`);
      branch.setAttribute("aria-label", `${expanded ? "Collapse" : "Expand"} ${tab.title}`);
      branch.setAttribute("aria-expanded", String(expanded));
      branch.disabled = !!filter;
      branch.onclick = () => action(() => call("tab.fold", {tabId: tab.id, folded: !tab.folded}));
      row.append(branch);
    }

    const focus = control("tab", tab.id);
    const name = tab.pinned ? `Pinned: ${tab.title}` : tab.title;
    const tabName = tab.discarded ? `${name} (unloaded)` : name;
    const hasAge = hasTabAge(tab);
    const age = hasAge ? `Opened ${openedDate.format(tab.openedAt)}` : "Opening time unknown";
    focus.title = `${tabName} · ${age}`;
    if (tab.pinned || tab.discarded || hasAge) focus.setAttribute("aria-label", focus.title);
    row.oncontextmenu = event => openTabMenu(event, tab, focus);
    if (selectionMode) {
      focus.setAttribute("aria-pressed", String(selection.has(tab.id)));
      row.dataset.selected = String(selection.has(tab.id));
      const check = document.createElement("span");
      check.className = "selection-check";
      check.setAttribute("aria-hidden", "true");
      focus.append(check);
    } else {
      bindTabDrag(focus, row, tab, byId, firstUnpinned, lastPinned);
    }
    focus.onclick = event => {
      if (event.shiftKey) selectRange(tab.id);
      else if (selectionMode) toggleTab(tab.id);
      else action(() => call("tab.focus", {tabId: tab.id}));
    };

    const title = document.createElement("span");
    title.className = "tab-title";
    title.textContent = tab.title;
    focus.append(siteIcon(tab), title);

    if (tab.pinned) {
      const pin = document.createElement("span");
      pin.className = "pin-icon";
      pin.setAttribute("aria-hidden", "true");
      focus.append(pin);
    }

    if (tab.discarded) {
      const unloaded = document.createElement("span");
      unloaded.className = "unloaded-icon";
      unloaded.textContent = "☾";
      unloaded.title = "Unloaded. Select to load.";
      unloaded.setAttribute("aria-hidden", "true");
      focus.append(unloaded);
    }

    if (descendants.length && !expanded) {
      const count = descendantCount(tab.id);
      const badge = document.createElement("span");
      badge.className = "branch-count";
      badge.textContent = count;
      badge.title = `${count} hidden ${count === 1 ? "tab" : "tabs"}`;
      focus.append(badge);
    }

    if (hasAge) {
      const badge = tabAge(tab, now);
      badge.setAttribute("aria-hidden", "true");
      focus.append(badge);
    }
    row.append(focus);
    entry.append(row);
    if (tab.note) {
      const marker = control("note-marker", `${tab.id}/note`);
      marker.textContent = "▤";
      const preview = document.createElement("div");
      preview.id = `note-${tab.id}`;
      preview.className = "note-preview";
      preview.textContent = tab.note;
      marker.setAttribute("aria-controls", preview.id);
      function showNote(expanded) {
        preview.hidden = !expanded;
        marker.setAttribute("aria-expanded", String(expanded));
        marker.title = expanded ? "Hide note" : "Show note";
        marker.setAttribute("aria-label", marker.title);
      }
      marker.onclick = () => {
        const expanded = preview.hidden;
        if (expanded) {
          expandedNotes.add(tab.id);
          collapsedSearchNotes.delete(tab.id);
        } else {
          expandedNotes.delete(tab.id);
          if (filter) collapsedSearchNotes.add(tab.id);
        }
        showNote(expanded);
      };
      const noteMatch = filter && tab.note.toLowerCase().includes(filter);
      showNote(expandedNotes.has(tab.id) || (noteMatch && !collapsedSearchNotes.has(tab.id)));
      row.append(marker);
      entry.append(preview);
    }
    if (!selectionMode) {
      const close = control("close-tab", `${tab.id}/close`);
      const closesBranch = tab.folded && branchChildren.length > 0;
      close.title = closesBranch ? "Close branch" : "Close tab";
      close.setAttribute("aria-label", closesBranch ? `Close branch: ${tab.title}` : `Close ${tab.title}`);
      close.onclick = () => action(() => closeTabs([tab]));
      row.append(close);
    }
    if (descendants.length && expanded) {
      const list = document.createElement("ul");
      list.className = "tree-branch";
      rendered.branch = list;
      list.append(...descendants.map(item));
      entry.append(list);
    }
    return entry;
  }

  const roots = children.get(null) ?? [];
  function collect(tab) {
    orderedTabs.push(tab);
    (children.get(tab.id) ?? []).forEach(collect);
  }
  roots.forEach(collect);
  tree.replaceChildren(...roots.filter(tab => !filter || matches.has(tab.id)).map(item));
  updateActiveRows(tabs);
  selectionChanged();
  if (focused) buttons.get(focused)?.focus({preventScroll: true});
}

async function render() {
  if (windowId === undefined) return;
  const revision = ++viewRevision;
  const [tree, contexts] = await Promise.all([call("tree.get", {appearance: true}), call("context.list")]);
  if (revision !== viewRevision) return;
  const current = contexts.find(context => context.windowId === windowId);
  moveTargets = contexts.filter(context => context.id !== current?.id);
  const name = $("name");
  if (name.value === (savedContextName ?? "")) name.value = current?.name ?? "";
  savedContextName = current?.name ?? "";
  updateSaveButtons();
  refreshTree(tree);
}

function scheduleRender() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => render().catch(error => {
    $("status").textContent = error.message;
  }), 80);
}

function updateSaveButtons() {
  const disabled = windowId === undefined || savingContext || !$("name").value.trim();
  $("save").disabled = $("park").disabled = disabled;
}

$("name").oninput = updateSaveButtons;
$("name-form").onsubmit = async event => {
  event.preventDefault();
  const field = $("name");
  const draft = field.value;
  const name = draft.trim();
  if (!name || savingContext) return;
  const closing = event.submitter?.id === "park";
  if (closing && !window.confirm("Save this tree and close its window? Save in-page drafts first.")) return;
  savingContext = true;
  $("save-warning").textContent = "";
  updateSaveButtons();
  await action(async () => {
    const {saved, warning} = await call(closing ? "context.park" : "context.bind", {name});
    if (saved && field.value === draft) field.value = closing && warning ? "" : name;
    const message = saved ? `Saved ${name}.` : "";
    if (warning) $("save-warning").textContent = [message, warning].filter(Boolean).join(" ");
    else $("status").textContent = message;
  });
  savingContext = false;
  updateSaveButtons();
};
$("filter").oninput = () => {
  $("clear-filter").hidden = !$("filter").value;
  collapsedSearchNotes.clear();
  scheduleRender();
};
$("clear-filter").onclick = () => {
  $("filter").value = "";
  $("filter").oninput();
  $("filter").focus();
};
$("clear-filter").hidden = !$("filter").value;
$("open-contexts").onclick = () => {
  browser.browserAction.openPopup({windowId}).catch(error => {
    $("status").textContent = error.message;
  });
};
$("bridge").onclick = () => action(async () => {
  $("status").textContent = "Connecting CLI…";
  const result = await browser.runtime.sendMessage({bridge: "connect"});
  if (!result.ok) throw new Error(result.error);
  $("status").textContent = "CLI connected.";
});
for (const event of [browser.tabs.onCreated, browser.tabs.onRemoved, browser.tabs.onUpdated,
  browser.tabs.onMoved, browser.tabs.onAttached, browser.tabs.onDetached, browser.tabs.onActivated,
  browser.windows.onRemoved, browser.storage.onChanged]) {
  event.addListener(scheduleRender);
}
browser.windows.getCurrent().then(win => {
  windowId = win.id;
  scheduleRender();
});
