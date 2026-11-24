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

function isTabSearch() {
  return ["current", "all", "recent"].includes(mode);
}

function updateBookmarkToggle() {
  const button = $("toggle-bookmarks");
  button.hidden = !isTabSearch();
  button.disabled = bookmarkBusy;
  button.setAttribute("aria-pressed", String(includeBookmarks));
  button.textContent = `Bookmarks ${includeBookmarks ? "on" : "off"} · Ctrl+B`;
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
    if (revision === viewRevision && includeBookmarks) status.textContent = `Bookmarks: ${error.message}`;
  }
}

async function toggleBookmarks() {
  if (busy || bookmarkBusy || !isTabSearch()) return;
  bookmarkBusy = true;
  updateBookmarkToggle();
  try {
    includeBookmarks = await SearchPreferences.set(!includeBookmarks);
    render();
    await refreshBookmarks();
  } catch (error) {
    status.textContent = error.message;
  } finally {
    bookmarkBusy = false;
    updateBookmarkToggle();
    search.focus();
  }
}

async function call(method, params = {}) {
  const reply = await browser.runtime.sendMessage({v: 1, method, params: {windowId, ...params}});
  if (!reply.ok) throw new Error(reply.error);
  return reply.result;
}

function highlight(index) {
  results.children[active]?.setAttribute("aria-selected", "false");
  active = index;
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
    call("context.save-preview").then(({warning}) => {
      if (chosen === context && !busy) status.textContent = warning;
    }).catch(() => {});
  }
}

function activate(index) {
  if (!matches[index] || busy) return;
  highlight(index);
  clearChoice();
  matches[index].run();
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

function render() {
  clearChoice();
  const terms = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const candidates = includeBookmarks && isTabSearch() ? [...entries, ...bookmarkEntries] : entries;
  matches = candidates.filter(({label, detail, note}) => {
    const text = `${label} ${detail} ${note ?? ""}`.toLowerCase();
    return terms.every(term => text.includes(term));
  });
  const now = Date.now();
  results.replaceChildren(...matches.map(({label, detail, note, tab, bookmark, location, url}, index) => {
    const row = document.createElement("li");
    row.className = "context-option";
    row.id = `result-${index}`;
    row.dataset.kind = bookmark ? "bookmark" : tab ?
      tab.windowId === null ? "saved" : tab.discarded ? "unloaded" : "tab" : mode;
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", "false");
    row.onclick = () => activate(index);
    const name = document.createElement("span");
    name.className = "context-name";
    name.textContent = name.title = label;
    const heading = document.createElement("div");
    heading.className = "context-option-heading";
    heading.append(name);
    if (tab && hasTabAge(tab)) heading.append(tabAge(tab, now));
    if (bookmark || tab) {
      const badge = document.createElement("span");
      badge.className = "tab-state-badge";
      badge.textContent = bookmark ? "Bookmark" : tab.windowId === null ? "Saved tab" :
        tab.discarded ? "Unloaded tab" : "Open tab";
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
    if (tab) {
      row.classList.add("has-close");
      const close = document.createElement("button");
      close.type = "button";
      close.className = "close-tab";
      close.textContent = "×";
      close.title = tab.windowId === null ? "Remove tab from saved context" : "Close tab";
      close.setAttribute("aria-label", `${close.title}: ${label}`);
      close.onclick = event => {
        event.stopPropagation();
        void closeResult(index);
      };
      row.append(close);
    }
    return row;
  }));
  results.hidden = matches.length === 0;
  search.setAttribute("aria-expanded", String(!results.hidden));
  const empty = mode === "closed" ? "Firefox has no recently closed tabs to show." : "No results.";
  status.textContent = matches.length ? "" : candidates.length ? "No matches." : empty;
  highlight(matches.length ? 0 : -1);
}

const views = {
  contexts: ["Contexts", "Search contexts"],
  commands: ["Command palette", "Search commands"],
  move: ["Move current tab", "Search destination contexts"],
  current: ["Tabs in this context", "Search by title, URL, or note"],
  all: ["Tabs in all contexts", "Search by title, URL, context, or note"],
  recent: ["Recent tabs", "Search recent tabs"],
  closed: ["Recently closed tabs", "Search by title or URL"],
  note: ["Note for current tab", ""],
};

function contextDetails(context) {
  if (context.windowId === windowId) return "Current window";
  if (context.windowId !== null) return "Open";
  return `Saved · ${context.tabs} ${context.tabs === 1 ? "tab" : "tabs"}`;
}

async function showNoteEditor(revision) {
  status.textContent = "Loading tab note…";
  const tab = (await call("palette.tabs")).find(item => item.active);
  if (!tab) throw new Error("No active tab in this window.");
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

function commandEntries() {
  const commands = [
    ["contexts", "Switch contexts", "Choose an open or saved context"],
    ["move", "Move current tab to…", "Send the active tab to another context"],
    ["note", "Add note to the current tab", "Write or edit the active tab’s note"],
    ["all", "Search tabs in all contexts", "Find tabs in open and saved contexts"],
    ["current", "Search tabs in this context", "Find tabs in the current window"],
    ["recent", "Recent tabs", "Find recently used tabs across contexts"],
    ["closed", "Search recently closed tabs", "Restore a tab from Firefox’s closed tabs list"],
    ["undo", "Undo close branch", "Restore the most recently closed branch"],
    ["approve-action", "Approve action", "Review and approve a pending one-time action"],
    ["action-event-log", "Action event log", "See approved actions and their execution results"],
    ["settings", "Settings", "Manage shortcuts, search preferences, and permissions"],
  ];
  return commands.sort(([a], [b]) => {
    const first = commandUsage[a];
    const second = commandUsage[b];
    return (second?.count ?? 0) - (first?.count ?? 0) ||
      (second?.lastUsedAt ?? 0) - (first?.lastUsedAt ?? 0);
  }).map(([id, label, detail]) => ({
    label,
    detail,
    run: () => {
      commandUsage[id] = {count: (commandUsage[id]?.count ?? 0) + 1, lastUsedAt: Date.now()};
      void call("palette.command-used", {commandId: id}).catch(() => {});
      if (id === "undo") return finish(() => call("branch.undo"));
      if (id === "approve-action") return finish(() => browser.tabs.create({url: browser.runtime.getURL("options.html#action-heading")}));
      if (id === "action-event-log") return finish(() => browser.tabs.create({url: browser.runtime.getURL("events.html")}));
      if (id === "settings") return finish(() => browser.runtime.openOptionsPage());
      return setMode(id);
    },
  }));
}

async function setMode(next) {
  if (busy) return;
  const revision = ++viewRevision;
  mode = next;
  updateBookmarkToggle();
  search.value = "";
  const [title, prompt] = views[next];
  $("panel-title").textContent = title;
  results.setAttribute("aria-label", title);
  search.placeholder = prompt;
  search.setAttribute("aria-label", prompt);
  $("commands").textContent = next === "contexts" ? "Commands" : next === "commands" ? "Contexts" : "Back to commands";
  const editingNote = next === "note";
  search.parentElement.hidden = editingNote;
  document.querySelector(".key-hints").hidden = editingNote;
  noteForm.hidden = true;
  if (!editingNote) search.focus();
  entries = [];
  render();
  let items;
  try {
    if (next === "commands") {
      items = commandEntries();
    } else if (next === "contexts") {
      items = contexts.map(context => ({
        label: context.name, detail: contextDetails(context), run: () => pickContext(context),
      }));
    } else if (next === "move") {
      status.textContent = "Finding the active tab…";
      const tabs = await call("palette.tabs");
      const tab = tabs.find(item => item.active);
      if (!tab) throw new Error("No active tab in this window.");
      items = contexts.filter(context => context.windowId !== windowId).map(context => ({
        label: context.name, detail: contextDetails(context),
        run: () => finish(() => call("tab.move", {contextId: context.id, tabIds: [tab.tabId]})),
      }));
    } else if (next === "note") {
      await showNoteEditor(revision);
      return;
    } else if (next === "closed") {
      status.textContent = "Loading recently closed tabs…";
      const tabs = await call("tab.closed.list");
      items = tabs.map(({sessionId, title, url}) => ({
        label: title,
        detail: url ?? "",
        run: () => finish(() => call("tab.closed.restore", {sessionId})),
      }));
    } else {
      status.textContent = "Loading tabs…";
      const tabs = await call("palette.tabs", {all: next === "all", recent: next === "recent", includeNotes: true});
      items = tabs.map(tab => ({
        label: tab.title, detail: [tab.contextName, tab.url].filter(Boolean).join(" · "), note: tab.note, tab,
        run: () => finish(() => call("tab.reveal", {tabId: tab.tabId, contextId: tab.contextId, windowId: tab.windowId})),
      }));
    }
    if (revision !== viewRevision) return;
    entries = items;
    render();
    await refreshBookmarks();
  } catch (error) {
    if (revision === viewRevision) status.textContent = error.message;
  }
}

window.addEventListener("focus", () => {
  if (document.activeElement !== document.body) return;
  if (!noteForm.hidden) noteInput.focus();
  else if (mode !== "note") search.focus();
});
setInterval(() => {
  const now = Date.now();
  for (const badge of results.querySelectorAll(".tab-age")) updateAge(badge, now);
}, 60000);

search.oninput = render;
search.onkeydown = event => {
  if (event.isComposing) return;
  if (event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "b" && isTabSearch()) {
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) void toggleBookmarks();
  } else if (event.key === "Escape" && mode !== "contexts" && mode !== "commands") {
    event.preventDefault();
    event.stopPropagation();
    setMode("commands");
  } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && matches.length) {
    event.preventDefault();
    clearChoice();
    const step = event.key === "ArrowDown" ? 1 : -1;
    highlight(Math.max(0, Math.min(matches.length - 1, active + step)));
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
$("replace").onclick = () => { if (chosen) openContext(chosen, true); };
$("commands").onclick = () => setMode(mode === "commands" ? "contexts" : "commands");
$("settings").onclick = () => finish(() => browser.runtime.openOptionsPage());
$("toggle-bookmarks").onclick = toggleBookmarks;

async function initialize() {
  windowId = (await browser.windows.getCurrent()).id;
  const [items, showCommands, usage, bookmarksEnabled] = await Promise.all([
    call("context.list"),
    browser.runtime.sendMessage({palette: "initial-mode", windowId}),
    call("palette.usage").catch(() => ({})),
    SearchPreferences.load(),
  ]);
  commandUsage = usage;
  includeBookmarks = bookmarksEnabled;
  contexts = items.sort((a, b) =>
    Number(b.windowId === windowId) - Number(a.windowId === windowId) ||
    (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0));
  $("replace").hidden = !contexts.some(context => context.windowId === windowId);
  $("commands").disabled = false;
  await setMode(showCommands ? "commands" : "contexts");
}

initialize().catch(error => { status.textContent = error.message; });
