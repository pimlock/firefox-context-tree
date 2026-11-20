"use strict";

const $ = id => document.getElementById(id);
let windowId;
let refreshTimer;
let viewRevision = 0;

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

function renderTree(tabs) {
  const children = new Map();
  for (const tab of tabs) {
    const siblings = children.get(tab.parentId) ?? [];
    siblings.push(tab);
    children.set(tab.parentId, siblings);
  }
  const filter = $("filter").value.trim().toLowerCase();

  function item(tab) {
    const descendants = (children.get(tab.id) ?? []).map(item).filter(Boolean);
    const matches = !filter || `${tab.title} ${tab.url}`.toLowerCase().includes(filter);
    if (!matches && !descendants.length) return null;
    const entry = document.createElement("li");
    const row = document.createElement("div");
    row.className = "row";
    if (tab.active) row.setAttribute("aria-current", "true");

    const branch = document.createElement(descendants.length ? "button" : "span");
    branch.className = "twist";
    if (descendants.length) {
      branch.textContent = tab.folded && !filter ? "▸" : "▾";
      branch.setAttribute("aria-label", `${tab.folded ? "Expand" : "Collapse"} ${tab.title}`);
      branch.setAttribute("aria-expanded", String(!tab.folded || !!filter));
      branch.onclick = () => action(() => call("tab.fold", {tabId: tab.id, folded: !tab.folded}));
    }

    const focus = document.createElement("button");
    focus.className = "tab";
    focus.textContent = tab.title;
    focus.title = tab.pinned ? `Pinned: ${tab.title}` : tab.title;
    focus.onclick = () => action(() => call("tab.focus", {tabId: tab.id}));
    row.append(branch, focus);
    entry.append(row);
    if (descendants.length && (!tab.folded || filter)) {
      const list = document.createElement("ul");
      list.append(...descendants);
      entry.append(list);
    }
    return entry;
  }

  $("tree").replaceChildren(...(children.get(null) ?? []).map(item).filter(Boolean));
}

async function render() {
  if (windowId === undefined) return;
  const revision = ++viewRevision;
  const [tree, contexts] = await Promise.all([call("tree.get"), call("context.list")]);
  if (revision !== viewRevision) return;
  const current = contexts.find(context => context.windowId === windowId);
  if (document.activeElement !== $("name")) $("name").value = current?.name ?? "";
  $("save").disabled = $("park").disabled = !current;
  renderTree(tree);

  $("contexts").replaceChildren(...contexts.map(context => {
    const item = document.createElement("li");
    const button = document.createElement("button");
    const live = context.windowId !== null;
    button.textContent = `${context.name} · ${live ? "Open" : context.tabs + " tabs"}`;
    button.disabled = context === current;
    button.onclick = () => action(async () => {
      if (current && !window.confirm(`Save and close ${current.name}, then switch to ${context.name}? Save in-page drafts first.`)) return;
      return call(current ? "context.switch" : "context.open", {contextId: context.id});
    });
    item.append(button);
    return item;
  }));
}

function scheduleRender() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => render().catch(error => {
    $("status").textContent = error.message;
  }), 80);
}

$("name-form").onsubmit = event => {
  event.preventDefault();
  action(() => call("context.bind", {name: $("name").value}));
};
$("save").onclick = () => action(async () => {
  await call("context.save");
  $("status").textContent = "Saved.";
});
$("park").onclick = () => {
  if (window.confirm("Save this tree and close its window? Save in-page drafts first.")) {
    action(() => call("context.park"));
  }
};
$("filter").oninput = scheduleRender;
$("bridge").onclick = () => action(async () => {
  await browser.runtime.sendMessage({bridge: "connect"});
  $("status").textContent = "Connection requested. Run the CLI to check it.";
});
for (const event of [browser.tabs.onCreated, browser.tabs.onRemoved, browser.tabs.onUpdated,
  browser.tabs.onMoved, browser.tabs.onAttached, browser.tabs.onDetached, browser.tabs.onActivated,
  browser.storage.onChanged]) {
  event.addListener(scheduleRender);
}
browser.windows.getCurrent().then(win => {
  windowId = win.id;
  scheduleRender();
});
