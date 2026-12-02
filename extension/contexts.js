"use strict";

const $ = id => document.getElementById(id);
const search = $("search");
const results = $("results");
const actions = $("actions");
const status = $("status");
const noteForm = $("note-form");
const noteInput = $("note");
let windowId;
let mode;
let contexts = [];
let entries = [];
let matches = [];
let active = -1;
let chosen;
let busy = false;
let viewRevision = 0;
let commandUsage = {};
let includeBookmarks = false;
let bookmarkEntries = [];
let bookmarkLoad;
let bookmarkBusy = false;
const tabSourceKeys = {saved: "searchIncludeSavedContexts.v1", closed: "searchIncludeRecentlyClosed.v1"};
const tabSources = {saved: false, closed: false};
let closedEntries = [];
let closedRevision = 0;
let searchShortcuts = {};

function isTabSearch() {
  return mode === "search-tabs";
}

function updateSearchToggles() {
  $("search-sources").hidden = !isTabSearch();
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
    hint.textContent = SearchShortcuts.label(shortcut);
    hint.hidden = !shortcut;
  }
}

async function loadBookmarks() {
  if (!bookmarkLoad) {
    bookmarkLoad = browser.bookmarks.getTree().then(roots => {
      const items = [];
      function visit(nodes, folders) {
        for (const node of nodes) {
          if (node.url) {
            items.push({
              label: node.title || node.url,
              detail: [...folders, node.url].join(" · "),
              location: folders.join(" / "),
              url: node.url,
              bookmark: true,
              run: () => finish(() => browser.tabs.create({windowId, url: node.url, active: true})),
            });
          } else if (node.children) {
            visit(node.children, node.title ? [...folders, node.title] : folders);
          }
        }
      }
      visit(roots, []);
      bookmarkEntries = items;
    }).catch(error => {
      bookmarkLoad = undefined;
      throw error;
    });
  }
  await bookmarkLoad;
}

async function refreshBookmarks() {
  if (!includeBookmarks || !isTabSearch()) return;
  const revision = viewRevision;
  try {
    await loadBookmarks();
    if (revision === viewRevision && includeBookmarks) render();
  } catch (error) {
    if (revision === viewRevision && includeBookmarks) {
      status.textContent = t("paletteSourceError", [t("searchSourceBookmarks"), error.message]);
    }
  }
}

async function toggleBookmarks() {
  if (busy || bookmarkBusy || !isTabSearch()) return;
  const revision = viewRevision;
  bookmarkBusy = true;
  updateSearchToggles();
  try {
    includeBookmarks = await SearchPreferences.set(!includeBookmarks);
    updateSearchToggles();
    if (isTabSearch()) render();
    await refreshBookmarks();
  } catch (error) {
    if (revision === viewRevision) status.textContent = error.message;
  } finally {
    bookmarkBusy = false;
    updateSearchToggles();
    if (revision === viewRevision) search.focus();
  }
}

async function refreshRecentlyClosed() {
  if (!isTabSearch() || !tabSources.closed) return;
  const revision = viewRevision;
  const request = ++closedRevision;
  const current = () => revision === viewRevision && request === closedRevision && tabSources.closed;
  try {
    const tabs = await call("tab.closed.list");
    if (!current()) return;
    closedEntries = tabs.map(({sessionId, title, url}) => ({
      label: title, detail: url ?? "", closed: true,
      run: () => finish(() => call("tab.closed.restore", {sessionId})),
    }));
    render();
  } catch (error) {
    if (current()) status.textContent = t("paletteSourceError", [t("searchSourceClosed"), error.message]);
  }
}

async function toggleTabSource(source) {
  const button = $(`toggle-${source}`);
  if (busy || button.disabled || !isTabSearch()) return;
  const revision = viewRevision;
  const enabled = !tabSources[source];
  button.disabled = true;
  try {
    await browser.storage.local.set({[tabSourceKeys[source]]: enabled});
    tabSources[source] = enabled;
    updateSearchToggles();
    if (source === "closed" && !enabled) {
      ++closedRevision;
      closedEntries = [];
    }
    if (isTabSearch()) render();
    if (revision === viewRevision) search.focus();
  } catch (error) {
    if (revision === viewRevision) status.textContent = error.message;
    return;
  } finally {
    button.disabled = false;
  }
  if (source === "closed" && enabled) await refreshRecentlyClosed();
}

async function call(method, params = {}) {
  const reply = await browser.runtime.sendMessage({v: 1, method, params: {windowId, ...params}});
  if (!reply.ok) throw new Error(replyError(reply));
  return reply.result;
}

function highlight(index) {
  results.children[active]?.setAttribute("aria-selected", "false");
  active = index;
  if (active >= renderedCount - 5) renderMore(active);
  const option = results.children[active];
  if (option) {
    option.setAttribute("aria-selected", "true");
    search.setAttribute("aria-activedescendant", option.id);
    option.scrollIntoView({block: "nearest"});
  } else {
    search.removeAttribute("aria-activedescendant");
  }
}

function clearChoice() {
  chosen = undefined;
  actions.hidden = true;
}

async function finish(callback) {
  if (busy) return;
  busy = true;
  status.textContent = "";
  $("open").disabled = $("replace").disabled = true;
  try {
    await callback();
    window.close();
  } catch (error) {
    status.textContent = error.message;
  } finally {
    busy = false;
    $("open").disabled = $("replace").disabled = false;
  }
}

function openContext(context, replace = false) {
  return finish(() => call(replace ? "context.switch" : "context.open", {contextId: context.id}));
}

function pickContext(context) {
  if (context.windowId !== null) return openContext(context);
  chosen = context;
  actions.hidden = false;
  $("open").focus();
  if (!$("replace").hidden) {
    call("context.save-preview").then(result => {
      if (chosen === context && !busy) status.textContent = resultWarning(result);
    }).catch(() => {});
  }
}

function activate(index) {
  if (!matches[index] || busy) return;
  highlight(index);
  clearChoice();
  matches[index].run();
}

function confirmContextClose(context) {
  if (busy) return;
  const deleting = context.windowId === null;
  const dialog = $("park-dialog");
  $("park-title").textContent = deleting ? t("paletteDeleteTitle", context.name) : t("paletteCloseTitle", context.name);
  $("park-description").textContent = deleting
    ? tp("paletteDeleteDescription", context.tabs)
    : t("paletteCloseDescription");
  const confirm = $("park-confirm");
  confirm.value = deleting ? "delete" : "park";
  confirm.textContent = deleting ? t("paletteDeletePermanently") : t("sidebarSaveAndClose");
  dialog.returnValue = "";
  dialog.onclose = async () => {
    if (dialog.returnValue !== confirm.value) return;
    busy = true;
    try {
      if (deleting) {
        await call("context.delete", {contextId: context.id, expectedTabs: context.tabs});
        contexts = contexts.filter(item => item.id !== context.id);
        entries = contextEntries();
        render();
        status.textContent = t("paletteDeleted", context.name);
        return;
      }
      const result = await call("context.park", {windowId: context.windowId, contextId: context.id});
      if (result.saved) {
        context.windowId = null;
        context.tabs = result.tabs;
        $("replace").hidden = !contexts.some(item => item.windowId === windowId);
        entries = contextEntries();
        render();
      }
      status.textContent = resultWarning(result) || t("paletteSavedAndClosed", context.name);
    } catch (error) {
      status.textContent = error.message;
    } finally {
      busy = false;
      search.focus();
    }
  };
  dialog.showModal();
}

async function closeResult(index) {
  const entry = matches[index];
  if (!entry?.tab || busy) return;
  busy = true;
  status.textContent = "";
  try {
    const tab = entry.tab;
    await call("tab.close", {tabIds: [tab.tabId], contextId: tab.contextId, windowId: tab.windowId});
    entries = entries.filter(item => item !== entry);
    render();
    if (tab.windowId !== null) await refreshRecentlyClosed();
    highlight(matches.length ? Math.min(index, matches.length - 1) : -1);
  } catch (error) {
    status.textContent = error.message;
  } finally {
    busy = false;
    search.focus();
  }
}

function noteExcerpt(note, terms) {
  const text = note.trim().replace(/\s+/g, " ");
  const normalized = text.toLowerCase();
  const match = terms.map(term => normalized.indexOf(term)).find(index => index >= 0) ?? 0;
  const start = Math.max(0, match - 18);
  const end = start + 140;
  return `${start ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

// Long result lists (thousands of tabs or bookmarks) render in batches. More options are appended
// when the highlight or scroll position nears the end, so every match stays reachable.
const renderBatch = 100;
let renderedCount = 0;
let renderTerms = [];

function renderMore(upTo) {
  const target = Math.min(matches.length, Math.max(upTo + 6, renderedCount + renderBatch));
  if (target <= renderedCount) return;
  const now = Date.now();
  const start = renderedCount;
  renderedCount = target;
  results.append(...matches.slice(start, target).map((entry, offset) => resultOption(entry, start + offset, now)));
}

function closable(entry) {
  return !!entry && (!!entry.tab || (!!entry.context && entry.context.windowId !== null));
}

function closeHighlighted() {
  const entry = matches[active];
  if (!closable(entry) || busy) return false;
  if (entry.context) confirmContextClose(entry.context);
  else void closeResult(active);
  return true;
}

function resultOption({label, detail, note, tab, context, bookmark, closed, location, url}, index, now) {
  const terms = renderTerms;
  const row = document.createElement("li");
  row.className = "context-option";
  row.id = `result-${index}`;
  row.dataset.kind = bookmark ? "bookmark" : closed ? "closed" : tab ?
    tab.windowId === null ? "saved" : tab.discarded ? "unloaded" : "tab" : mode;
  row.setAttribute("role", "option");
  row.setAttribute("aria-selected", "false");
  // Only part of a long list may be in the DOM; tell assistive technology the full size.
  row.setAttribute("aria-setsize", String(matches.length));
  row.setAttribute("aria-posinset", String(index + 1));
  row.onclick = () => activate(index);
  const name = document.createElement("span");
  name.className = "context-name";
  name.textContent = name.title = label;
  const heading = document.createElement("div");
  heading.className = "context-option-heading";
  heading.append(name);
  if (tab && hasTabAge(tab)) heading.append(tabAge(tab, now));
  if (bookmark || closed || tab) {
    const badge = document.createElement("span");
    badge.className = "tab-state-badge";
    badge.textContent = bookmark ? t("paletteBadgeBookmark") : closed ? t("paletteBadgeClosed")
      : tab.windowId === null ? t("paletteBadgeSaved") : tab.discarded ? t("paletteBadgeUnloaded") : t("paletteBadgeOpen");
    heading.append(badge);
  }
  const state = document.createElement("span");
  state.className = "context-state";
  state.title = detail;
  const source = tab?.contextName ?? location;
  if (source) {
    const context = document.createElement("span");
    context.className = "result-context";
    context.textContent = source;
    const address = document.createElement("span");
    address.className = "result-url";
    address.textContent = tab?.url ?? url ?? "";
    state.append(context, address);
  } else {
    state.textContent = detail;
  }
  row.append(heading, state);
  if (note?.trim()) {
    const preview = document.createElement("span");
    preview.className = "context-note";
    preview.textContent = noteExcerpt(note, terms);
    preview.title = note;
    row.append(preview);
  }
  if (tab || (context && context.windowId !== null)) {
    row.classList.add("has-close");
    row.setAttribute("aria-keyshortcuts", "Shift+Delete");
    const close = document.createElement("button");
    close.type = "button";
    close.className = "close-tab";
    // Pointer shortcut. Keyboard users press Shift+Delete on the highlighted option.
    close.tabIndex = -1;
    close.textContent = "×";
    close.title = context ? t("paletteCloseContext") : tab.windowId === null ? t("paletteRemoveSavedTab") : t("menuCloseTab");
    close.setAttribute("aria-label", t("paletteCloseLabel", [close.title, label]));
    close.onclick = event => {
      event.stopPropagation();
      if (context) confirmContextClose(context);
      else void closeResult(index);
    };
    row.append(close);
  }
  return row;
}

function render() {
  clearChoice();
  const terms = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const candidates = isTabSearch() ? [
    ...entries.filter(entry => tabSources.saved || entry.tab.windowId !== null),
    ...(tabSources.closed ? closedEntries : []),
    ...(includeBookmarks ? bookmarkEntries : []),
  ] : entries;
  matches = candidates.filter(entry => {
    entry.haystack ??= `${entry.label} ${entry.detail} ${entry.note ?? ""}`.toLowerCase();
    return terms.every(term => entry.haystack.includes(term));
  });
  if (mode === "commands" && terms.length) {
    const startsWithQuery = entry => Number(entry.label.toLowerCase().startsWith(terms[0]));
    matches.sort((a, b) => startsWithQuery(b) - startsWithQuery(a));
  }
  renderTerms = terms;
  renderedCount = 0;
  results.replaceChildren();
  renderMore(0);
  results.hidden = matches.length === 0;
  $("close-hint").hidden = !matches.some(closable);
  search.setAttribute("aria-expanded", String(!results.hidden));
  status.textContent = matches.length ? "" : candidates.length ? t("paletteNoMatches") : t("paletteNoResults");
  highlight(matches.length ? 0 : -1);
}

const views = {
  contexts: () => [t("contextsTitle"), t("paletteSearchContexts")],
  commands: () => [t("paletteTitle"), t("paletteSearchCommands")],
  move: () => [t("paletteMoveTitle"), t("paletteSearchDestinations")],
  "search-tabs": () => [t("commandSearchTabs"), t("paletteSearchTabs")],
  note: () => [t("paletteNoteTitle"), ""],
};

function contextDetails(context) {
  if (context.windowId === windowId) return t("paletteCurrentWindow");
  if (context.windowId !== null) return t("paletteOpen");
  return tp("paletteSavedTabs", context.tabs);
}

function contextEntries() {
  return contexts.map(context => ({
    label: context.name, detail: contextDetails(context), context, run: () => pickContext(context),
  }));
}

async function showNoteEditor(revision) {
  status.textContent = t("paletteLoadingNote");
  const tab = (await call("palette.tabs")).find(item => item.active);
  if (!tab) throw new Error(t("paletteNoActiveTab"));
  const {note} = await call("tab.note.get", {tabId: tab.tabId});
  if (revision !== viewRevision) return;
  const label = $("note-label");
  label.textContent = label.title = tab.title;
  noteInput.value = note;
  noteForm.onsubmit = event => {
    event.preventDefault();
    finish(() => call("tab.note.set", {tabId: tab.tabId, note: noteInput.value}));
  };
  status.textContent = "";
  noteForm.hidden = false;
  noteInput.focus();
}

async function actionTabs(selected) {
  if (selected.length) return selected;
  const tab = (await call("palette.tabs")).find(item => item.active);
  if (!tab) throw new Error(t("paletteNoActiveTab"));
  return [{id: tab.tabId, title: tab.title, url: tab.url}];
}

function commandEntries(selected = []) {
  // Labels for the current tab, one selected tab, or several selected tabs.
  const pick = (current, one, many) => selected.length > 1 ? many : selected.length ? one : current;
  const tabAction = async (method, params = {}) => {
    const tabs = await actionTabs(selected);
    await call(method, {tabIds: tabs.map(tab => tab.id), ...params});
  };
  const commands = [
    ["contexts", t("commandSwitchContexts"), t("commandSwitchContextsDetail")],
    ["new-tab", t("commandNewTab"), t("commandNewTabDetail"),
      () => finish(() => call("tab.open", {url: "about:newtab"}))],
    ["duplicate-tab", selected.length > 1 ? t("menuDuplicateSelected") : t("menuDuplicateTab"),
      pick(t("commandDuplicateCurrentDetail"), t("commandDuplicateSelectedOneDetail"), t("commandDuplicateSelectedDetail")),
      () => finish(() => tabAction("tab.duplicate"))],
    ["pin-tab", selected.length > 1 ? t("commandPinSelected") : t("menuPinTab"),
      pick(t("commandPinCurrentDetail"), t("commandPinSelectedOneDetail"), t("commandPinSelectedDetail")),
      () => finish(() => tabAction("tab.pin", {pinned: true}))],
    ["unpin-tab", selected.length > 1 ? t("commandUnpinSelected") : t("menuUnpinTab"),
      pick(t("commandUnpinCurrentDetail"), t("commandUnpinSelectedOneDetail"), t("commandUnpinSelectedDetail")),
      () => finish(() => tabAction("tab.pin", {pinned: false}))],
    ["move", pick(t("commandMoveCurrent"), t("commandMoveSelectedOne"), t("commandMoveSelected")), t("commandMoveDetail")],
    ["copy-markdown", pick(t("commandCopyCurrent"), t("commandCopySelectedOne"), t("commandCopySelected")),
      t("commandCopyDetail")],
    ["close", pick(t("commandCloseCurrent"), t("commandCloseSelectedOne"), t("commandCloseSelected")),
      t("commandCloseDetail")],
    ["note", t("commandNote"), t("commandNoteDetail")],
    ["search-tabs", t("commandSearchTabs"), t("commandSearchTabsDetail")],
    ["undo", t("commandUndo"), t("commandUndoDetail")],
    ["approve-action", t("commandApproveAction"), t("commandApproveActionDetail")],
    ["action-event-log", t("commandActionEventLog"), t("commandActionEventLogDetail")],
    ["action-analytics", t("commandActionAnalytics"), t("commandActionAnalyticsDetail")],
    ["settings", t("settingsTitle"), t("commandSettingsDetail")],
  ];
  return commands.sort(([a], [b]) => {
    const first = commandUsage[a];
    const second = commandUsage[b];
    return (second?.count ?? 0) - (first?.count ?? 0) ||
      (second?.lastUsedAt ?? 0) - (first?.lastUsedAt ?? 0);
  }).map(([id, label, detail, runCommand]) => ({
    label,
    detail,
    run: () => {
      commandUsage[id] = {count: (commandUsage[id]?.count ?? 0) + 1, lastUsedAt: Date.now()};
      void call("palette.command-used", {commandId: id}).catch(() => {});
      if (runCommand) return runCommand();
      if (id === "move") return setMode(id, selected);
      if (id === "copy-markdown") return finish(async () => {
        const tabs = await actionTabs(selected);
        if (!tabs.some(tab => tab.url)) throw new Error(t("paletteNoLinks"));
        await writeTabLinks(tabs, true);
      });
      if (id === "close") return finish(async () => {
        const tabs = await actionTabs(selected);
        await call("tab.close", {tabIds: tabs.map(tab => tab.id), includeFoldedBranches: true});
      });
      if (id === "undo") return finish(() => call("branch.undo"));
      if (id === "approve-action") return finish(() => browser.tabs.create({url: browser.runtime.getURL("options.html#action-heading")}));
      if (id === "action-event-log") return finish(() => browser.tabs.create({url: browser.runtime.getURL("events.html")}));
      if (id === "action-analytics") return finish(() => browser.tabs.create({url: browser.runtime.getURL("analytics.html")}));
      if (id === "settings") return finish(() => browser.runtime.openOptionsPage());
      return setMode(id);
    },
  }));
}

async function setMode(next, selected = []) {
  if (busy) return;
  const revision = ++viewRevision;
  mode = next;
  updateSearchToggles();
  search.value = "";
  const [defaultTitle, prompt] = views[next]();
  const title = next === "move" && selected.length ? tp("paletteMoveSelectedTitle", selected.length) : defaultTitle;
  $("move-options").hidden = next !== "move";
  $("move-children").checked = false;
  $("panel-title").textContent = title;
  results.setAttribute("aria-label", title);
  search.placeholder = prompt;
  search.setAttribute("aria-label", prompt);
  $("commands").textContent = next === "contexts" ? t("paletteCommands")
    : next === "commands" ? t("contextsTitle") : t("paletteBackToCommands");
  const editingNote = next === "note";
  search.parentElement.hidden = editingNote;
  document.querySelector(".key-hints").hidden = editingNote;
  noteForm.hidden = true;
  if (!editingNote) search.focus();
  entries = [];
  closedEntries = [];
  render();
  let items;
  try {
    if (next === "commands") {
      const [sidebar] = browser.extension.getViews({type: "sidebar", windowId});
      const selectedTabs = sidebar?.selectedTabs?.() ?? [];
      items = commandEntries(Array.from(selectedTabs, ({id, title, url}) => ({id, title, url})));
    } else if (next === "contexts") {
      items = contextEntries();
    } else if (next === "move") {
      const tabIds = (await actionTabs(selected)).map(tab => tab.id);
      items = contexts.filter(context => context.windowId !== windowId).map(context => ({
        label: context.name, detail: contextDetails(context),
        run: () => finish(() => call("tab.move", {contextId: context.id, tabIds, includeDescendants: $("move-children").checked})),
      }));
    } else if (next === "note") {
      await showNoteEditor(revision);
      return;
    } else {
      status.textContent = t("paletteLoadingTabs");
      const tabs = await call("palette.tabs", {all: true, includeNotes: true, includeUnnamed: true});
      items = tabs.sort((a, b) => Number(a.windowId === null) - Number(b.windowId === null) ||
        (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0)).map(tab => ({
        label: tab.title, detail: [tab.contextName, tab.url].filter(Boolean).join(" · "), note: tab.note, tab,
        run: () => finish(() => call("tab.reveal", {tabId: tab.tabId, contextId: tab.contextId, windowId: tab.windowId})),
      }));
    }
    if (revision !== viewRevision) return;
    entries = items;
    render();
    await Promise.all([refreshBookmarks(), refreshRecentlyClosed()]);
  } catch (error) {
    if (revision === viewRevision) status.textContent = error.message;
  }
}

window.addEventListener("focus", () => {
  if (document.activeElement !== document.body) return;
  if (!noteForm.hidden) noteInput.focus();
  else if (mode !== "note") search.focus();
});
window.addEventListener("keydown", event => {
  if (!isTabSearch()) return;
  const shortcut = SearchShortcuts.fromEvent(event);
  if (!shortcut) return;
  const source = Object.keys(searchShortcuts).find(source => searchShortcuts[source] === shortcut);
  if (!source) return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) $(`toggle-${source}`).click();
});
setInterval(() => {
  const now = Date.now();
  for (const badge of results.querySelectorAll(".tab-age")) updateAge(badge, now);
}, 60000);

search.oninput = render;
results.onscroll = () => {
  if (results.scrollTop + results.clientHeight >= results.scrollHeight - 200) renderMore(renderedCount);
};
search.onkeydown = event => {
  if (event.isComposing) return;
  if (event.key === "Escape" && mode !== "contexts" && mode !== "commands") {
    event.preventDefault();
    event.stopPropagation();
    setMode("commands");
  } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && matches.length) {
    event.preventDefault();
    clearChoice();
    const step = event.key === "ArrowDown" ? 1 : -1;
    highlight(Math.max(0, Math.min(matches.length - 1, active + step)));
  } else if ((event.key === "PageDown" || event.key === "PageUp") && matches.length) {
    event.preventDefault();
    clearChoice();
    const step = event.key === "PageDown" ? 5 : -5;
    highlight(Math.max(0, Math.min(matches.length - 1, active + step)));
  } else if (event.key === "Delete" && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey &&
    search.selectionStart === search.selectionEnd) {
    // With selected text, leave Shift+Delete to the field (Cut on Windows).
    if (closeHighlighted()) event.preventDefault();
  } else if (event.key === "Enter" && matches.length) {
    event.preventDefault();
    activate(active);
  }
};

noteForm.onkeydown = event => {
  if (event.key !== "Escape" || event.isComposing) return;
  event.preventDefault();
  event.stopPropagation();
  setMode("commands");
};

$("open").onclick = () => { if (chosen) openContext(chosen); };
$("delete-context").onclick = () => { if (chosen) confirmContextClose(chosen); };
$("replace").onclick = () => { if (chosen) openContext(chosen, true); };
$("commands").onclick = () => setMode(mode === "commands" ? "contexts" : "commands");
$("settings").onclick = () => finish(() => browser.runtime.openOptionsPage());
$("toggle-bookmarks").onclick = toggleBookmarks;
$("toggle-saved").onclick = () => toggleTabSource("saved");
$("toggle-closed").onclick = () => toggleTabSource("closed");

async function initialize() {
  windowId = (await browser.windows.getCurrent()).id;
  const [items, showCommands, usage, bookmarksEnabled, sources, shortcuts] = await Promise.all([
    call("context.list"),
    browser.runtime.sendMessage({palette: "initial-mode", windowId}),
    call("palette.usage").catch(() => ({})),
    SearchPreferences.load(),
    browser.storage.local.get(Object.values(tabSourceKeys)),
    SearchShortcuts.load(),
  ]);
  commandUsage = usage;
  includeBookmarks = bookmarksEnabled;
  searchShortcuts = shortcuts;
  for (const [source, key] of Object.entries(tabSourceKeys)) tabSources[source] = sources[key] === true;
  contexts = items.sort((a, b) =>
    Number(b.windowId === windowId) - Number(a.windowId === windowId) ||
    (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0));
  $("replace").hidden = !contexts.some(context => context.windowId === windowId);
  $("commands").disabled = false;
  await setMode(showCommands ? "commands" : "contexts");
}

initialize().catch(error => { status.textContent = error.message; });
