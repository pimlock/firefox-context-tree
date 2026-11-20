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
  matches = entries.filter(({label, detail, note}) => {
    const text = `${label} ${detail} ${note ?? ""}`.toLowerCase();
    return terms.every(term => text.includes(term));
  });
  results.replaceChildren(...matches.map(({label, detail, note}, index) => {
    const row = document.createElement("li");
    row.className = "context-option";
    row.id = `result-${index}`;
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", "false");
    row.onclick = () => activate(index);
    const name = document.createElement("span");
    name.className = "context-name";
    name.textContent = name.title = label;
    const state = document.createElement("span");
    state.className = "context-state";
    state.textContent = state.title = detail;
    row.append(name, state);
    if (note?.trim()) {
      const preview = document.createElement("span");
      preview.className = "context-note";
      preview.textContent = noteExcerpt(note, terms);
      preview.title = note;
      row.append(preview);
    }
    return row;
  }));
  results.hidden = matches.length === 0;
  search.setAttribute("aria-expanded", String(!results.hidden));
  const empty = mode === "closed" ? "Firefox has no recently closed tabs to show." : "No results.";
  status.textContent = matches.length ? "" : entries.length ? "No matches." : empty;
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

async function setMode(next) {
  if (busy) return;
  const revision = ++viewRevision;
  mode = next;
  search.value = "";
  const [title, prompt] = views[next];
  $("panel-title").textContent = title;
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
      items = [
        ["Switch contexts", "Choose an open or saved context", "contexts"],
        ["Move current tab to…", "Send the active tab to another context", "move"],
        ["Add note to the current tab", "Write or edit the active tab’s note", "note"],
        ["Search tabs in all contexts", "Find tabs in open and saved contexts", "all"],
        ["Search tabs in this context", "Find tabs in the current window", "current"],
        ["Recent tabs", "Find recently used tabs across contexts", "recent"],
        ["Search recently closed tabs", "Restore a tab from Firefox’s closed tabs list", "closed"],
      ].map(([label, detail, destination]) => ({label, detail, run: () => setMode(destination)}));
      items.push({
        label: "Undo close branch",
        detail: "Restore the most recently closed branch",
        run: () => finish(() => call("branch.undo")),
      });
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
      items = tabs.map(({tabId, title, url, note, contextId, windowId: targetWindowId, contextName}) => ({
        label: title, detail: [contextName, url].filter(Boolean).join(" · "), note,
        run: () => finish(() => call("tab.reveal", {tabId, contextId, windowId: targetWindowId})),
      }));
    }
    if (revision !== viewRevision) return;
    entries = items;
    render();
  } catch (error) {
    if (revision === viewRevision) status.textContent = error.message;
  }
}

window.addEventListener("focus", () => {
  if (document.activeElement !== document.body) return;
  if (!noteForm.hidden) noteInput.focus();
  else if (mode !== "note") search.focus();
});
search.oninput = render;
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

async function initialize() {
  windowId = (await browser.windows.getCurrent()).id;
  const [items, showCommands] = await Promise.all([
    call("context.list"),
    browser.runtime.sendMessage({palette: "initial-mode", windowId}),
  ]);
  contexts = items;
  $("replace").hidden = !contexts.some(context => context.windowId === windowId);
  $("commands").disabled = false;
  await setMode(showCommands ? "commands" : "contexts");
}

initialize().catch(error => { status.textContent = error.message; });
