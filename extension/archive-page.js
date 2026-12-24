"use strict";

// The Archive page: archived contexts, newest first, with one search over their names and notes and their tabs' titles,
// addresses and notes. Needs i18n.js and search-match.js.

const $ = id => document.getElementById(id);
const search = $("archive-search");
let archive = [];
let loaded = false;
let busy = false;
// Contexts the user opened or closed, by ID. The others are open only while a search shows some of their tabs.
const toggled = new Map();

async function call(method, params = {}) {
  const reply = await browser.runtime.sendMessage({v: 1, method, params});
  if (!reply.ok) throw new Error(replyError(reply));
  return reply.result;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// The text with the searched words marked.
function marked(tag, className, text, words) {
  const node = element(tag, className);
  const ranges = words
    .map(word => SearchMatch.find(text, word))
    .filter(Boolean)
    .sort((a, b) => a[0] - b[0]);
  let end = 0;
  for (const [from, to] of ranges) {
    if (from < end) continue;
    node.append(text.slice(end, from), element("mark", "", text.slice(from, to)));
    end = to;
  }
  node.append(text.slice(end));
  return node;
}

// The contexts to show and their tabs: all of them when the name or note matches, otherwise only the tabs that match.
function matching(query) {
  if (!query) return archive.map(context => ({context, tabs: context.tabs, partial: false}));
  return archive.flatMap(context => {
    const own = {label: context.name, haystack: `${context.name} ${context.note}`.toLowerCase()};
    if (SearchMatch.filter([own], query).length) return [{context, tabs: context.tabs, partial: false}];
    const tabs = SearchMatch.filter(
      context.tabs.map(tab => ({
        tab,
        label: tab.title,
        haystack: `${tab.title} ${tab.url} ${tab.note} ${context.name}`.toLowerCase(),
      })),
      query,
    );
    return tabs.length ? [{context, tabs: tabs.map(({tab}) => tab), partial: true}] : [];
  });
}

function levels(tabs) {
  const depth = new Map();
  for (const tab of tabs) depth.set(tab.id, depth.has(tab.parentId) ? depth.get(tab.parentId) + 1 : 0);
  return depth;
}

function tabRow(context, tab, level, words) {
  const item = element("li");
  item.style.setProperty("--level", level);
  const button = element("button", "archive-tab");
  button.type = "button";
  button.title = t("archiveOpenTab", tab.title);
  button.append(marked("span", "", tab.title, words), marked("span", "archive-meta", tab.url, words));
  if (tab.note) button.append(marked("span", "archive-meta archive-tab-note", tab.note, words));
  button.onclick = () =>
    run(async () => {
      const {id: windowId} = await browser.windows.getCurrent();
      await call("archive.tab.open", {contextId: context.id, tabId: tab.id, windowId});
    });
  item.append(button);
  return item;
}

function actionButton(label, className, onclick) {
  const button = element("button", className, label);
  button.type = "button";
  button.onclick = onclick;
  return button;
}

function contextRow({context, tabs, partial}, words) {
  const row = element("details", "event");
  row.contextId = context.id;
  row.open = toggled.get(context.id) ?? partial;
  const summary = element("summary");
  const date = element("time", "", t("archivedOn", formatDate(context.archivedAt)));
  date.dateTime = new Date(context.archivedAt).toISOString();
  date.title = formatRelativeTime(context.archivedAt);
  const meta = element("span", "archive-meta");
  meta.append(date, ` · ${tp("paletteTabCount", context.tabs.length)}`);
  if (partial) meta.append(` · ${tp("archiveMatches", tabs.length)}`);
  summary.append(marked("span", "event-title", context.name, words), meta);
  if (context.note) summary.append(marked("span", "archive-note", context.note, words));
  summary.onclick = () => toggled.set(context.id, !row.open);

  const body = element("div", "event-body");
  const list = element("ul", "archive-tabs");
  list.setAttribute("role", "list");
  const actions = element("div", "actions");
  actions.append(
    actionButton(t("archiveRestoreOpen"), "primary", () => restore(context, true)),
    actionButton(t("archiveRestore"), "", () => restore(context, false)),
    actionButton(t("paletteDeletePermanentlyMenu"), "danger quiet", () => confirmDelete(context)),
  );
  body.append(tabs.length ? list : element("p", "description", t("archiveNoTabs")), actions);
  row.append(summary, body);
  // Tabs are drawn when the context is opened: an archive can hold thousands.
  const draw = () => {
    if (!row.open || list.children.length) return;
    const depth = partial ? new Map() : levels(tabs);
    list.append(...tabs.map(tab => tabRow(context, tab, depth.get(tab.id) ?? 0, words)));
  };
  row.ontoggle = draw;
  draw();
  return row;
}

function render() {
  if (!loaded) return;
  const query = search.value.trim();
  const shown = matching(query);
  const words = SearchMatch.terms(query);
  $("archive-list").replaceChildren(...shown.map(match => contextRow(match, words)));
  $("archive-empty").hidden = shown.length > 0;
  $("archive-empty").textContent = archive.length ? t("archiveNoMatches") : t("archiveEmpty");
}

async function refresh() {
  const pressed = document.activeElement;
  archive = await call("archive.list");
  loaded = true;
  render();
  if (pressed?.isConnected === false) search.focus();
}

async function run(work) {
  if (busy) return;
  busy = true;
  $("archive-status").textContent = "";
  try {
    await work();
  } catch (error) {
    $("archive-status").textContent = error.message;
  } finally {
    busy = false;
  }
}

function restore(context, open) {
  return run(async () => {
    const {name} = await call("archive.restore", {contextId: context.id, open});
    await refresh();
    $("archive-status").textContent = open ? t("archiveRestoredOpen", name) : t("archiveRestored", name);
  });
}

function confirmDelete(context) {
  const dialog = $("archive-delete");
  showNamed($("archive-delete-title"), t("paletteDeleteTitle", "{0}"), context.name);
  $("archive-delete-description").textContent = tp("paletteDeleteDescription", context.tabs.length);
  dialog.returnValue = "";
  dialog.onclose = () => {
    if (dialog.returnValue !== "delete") return;
    void run(async () => {
      await call("archive.delete", {contextId: context.id});
      await refresh();
      $("archive-status").textContent = t("paletteDeleted", context.name);
      search.focus();
    });
  };
  dialog.showModal();
}

search.oninput = () => {
  toggled.clear();
  render();
};
const reload = () =>
  refresh().catch(error => {
    $("archive-status").textContent = error.message;
  });
browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes["archivedContexts.v1"] && !busy) void reload();
});
void reload();
