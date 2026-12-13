"use strict";

// Renders the sidebar tree into a small fake DOM to check ARIA tree semantics, keyboard wiring,
// and that updates reuse rows instead of rebuilding the whole tree.
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const vm = require("node:vm");
const {settle} = require("./helpers/firefox");
const {fakeI18n} = require("./helpers/i18n");

function matches(node, selector) {
  if (selector.includes(",")) return selector.split(",").some(part => matches(node, part));
  const parts = selector.trim().split(/\s+/);
  const own = parts.pop();
  const simple = (element, part) => {
    if (part.endsWith(":not(:disabled)")) return !element.disabled && simple(element, part.split(":")[0]);
    if (part.startsWith("#")) return element.id === part.slice(1);
    if (part.startsWith(".")) return element.className.split(/\s+/).includes(part.slice(1));
    const attribute = part.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/);
    if (attribute) {
      const value = element.getAttribute(attribute[1]);
      return attribute[2] === undefined ? value !== null : value === attribute[2];
    }
    return element.tagName === part.toUpperCase();
  };
  if (!simple(node, own)) return false;
  let ancestor = node.parentNode;
  for (const part of parts.reverse()) {
    while (ancestor && !simple(ancestor, part)) ancestor = ancestor.parentNode;
    if (!ancestor) return false;
    ancestor = ancestor.parentNode;
  }
  return true;
}

function fakeDocument() {
  const stats = {created: 0, inserted: 0, removed: 0};
  const document = {activeElement: null, documentElement: {clientWidth: 240}, addEventListener() {}};
  class FakeElement {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.childNodes = [];
      this.parentNode = null;
      this.attrs = new Map();
      this.dataset = new Proxy(
        {},
        {
          set: (target, name, value) => {
            target[name] = String(value);
            this.attrs.set(`data-${name.replace(/[A-Z]/g, char => "-" + char.toLowerCase())}`, String(value));
            return true;
          },
        },
      );
      this.style = {};
      this.className = "";
      this.classList = {
        add: name => {
          this.className += ` ${name}`;
        },
        toggle: (name, force) => {
          const names = this.className.split(/\s+/).filter(item => item && item !== name);
          this.className = ((force ?? !this.className.split(/\s+/).includes(name)) ? [...names, name] : names).join(
            " ",
          );
        },
      };
      this.value = "";
    }
    get id() {
      return this.getAttribute("id") ?? "";
    }
    set id(value) {
      this.attrs.set("id", value);
    }
    get parentElement() {
      return this.parentNode;
    }
    get firstChild() {
      return this.childNodes[0] ?? null;
    }
    get offsetWidth() {
      return 160;
    }
    get scrollHeight() {
      return 200;
    }
    get children() {
      return this.childNodes;
    }
    get firstElementChild() {
      return this.childNodes[0] ?? null;
    }
    get nextSibling() {
      const siblings = this.parentNode?.childNodes;
      return siblings ? (siblings[siblings.indexOf(this) + 1] ?? null) : null;
    }
    get isConnected() {
      let node = this;
      while (node.parentNode) node = node.parentNode;
      return node === document.body;
    }
    getAttribute(name) {
      return this.attrs.has(name) ? this.attrs.get(name) : null;
    }
    hasAttribute(name) {
      return this.attrs.has(name);
    }
    setAttribute(name, value) {
      this.attrs.set(name, String(value));
    }
    removeAttribute(name) {
      this.attrs.delete(name);
      if (name.startsWith("data-")) delete this.dataset[name.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())];
    }
    insertBefore(node, reference) {
      node.remove();
      const index = reference ? this.childNodes.indexOf(reference) : this.childNodes.length;
      this.childNodes.splice(index, 0, node);
      node.parentNode = this;
      stats.inserted++;
      if (document.activeElement && !document.activeElement.isConnected) document.activeElement = document.body;
      return node;
    }
    append(...nodes) {
      for (const node of nodes) this.insertBefore(node, null);
    }
    replaceChildren(...nodes) {
      for (const node of [...this.childNodes]) node.remove();
      this.append(...nodes);
    }
    remove() {
      if (!this.parentNode) return;
      const siblings = this.parentNode.childNodes;
      siblings.splice(siblings.indexOf(this), 1);
      this.parentNode = null;
      stats.removed++;
      if (document.activeElement && !document.activeElement.isConnected) document.activeElement = document.body;
    }
    contains(node) {
      for (; node; node = node.parentNode) if (node === this) return true;
      return false;
    }
    closest(selector) {
      for (let node = this; node; node = node.parentNode) if (matches(node, selector)) return node;
      return null;
    }
    querySelectorAll(selector) {
      return this.childNodes.flatMap(child => [
        ...(matches(child, selector) ? [child] : []),
        ...child.querySelectorAll(selector),
      ]);
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }
    focus() {
      document.activeElement = this;
    }
    select() {}
    scrollIntoView() {}
    getBoundingClientRect() {
      return {left: 0, top: 0, bottom: 28, width: 200, height: 28};
    }
  }
  document.body = new FakeElement("body");
  document.activeElement = document.body;
  const ids = new Map();
  document.getElementById = id => {
    if (!ids.has(id)) {
      const element = new FakeElement(id === "tree" ? "ul" : "div");
      element.id = id;
      if (id === "tree") document.body.append(element);
      ids.set(id, element);
    }
    return ids.get(id);
  };
  document.createElement = tag => {
    stats.created++;
    return new FakeElement(tag);
  };
  return {document, stats};
}

// Firefox's tabs.UpdatePropertyName values. An unknown name makes addListener throw.
const UPDATE_PROPERTIES = new Set([
  "attention",
  "audible",
  "autoDiscardable",
  "discarded",
  "favIconUrl",
  "hidden",
  "isArticle",
  "mutedInfo",
  "pinned",
  "sharingState",
  "status",
  "title",
  "url",
]);

function sidebar({currentWindow = null, contexts = [], stored = {}} = {}) {
  const {document, stats} = fakeDocument();
  const messages = [];
  const listeners = [];
  const storageListeners = [];
  const sidebarTitles = [];
  const windowListeners = [];
  const events = new Proxy(
    {},
    {
      get: (_target, name) => ({
        addListener(_listener, filter) {
          for (const property of filter?.properties ?? []) {
            if (!UPDATE_PROPERTIES.has(property)) throw new Error(`Invalid tabs.onUpdated property: ${property}`);
          }
          listeners.push({name, filter});
        },
      }),
    },
  );
  const browser = {
    tabs: events,
    storage: {
      onChanged: {
        addListener(listener) {
          listeners.push({name: "onChanged"});
          storageListeners.push(listener);
        },
      },
      local: {get: async () => ({...stored})},
    },
    windows: {
      onRemoved: events.onRemoved,
      getCurrent: () => (currentWindow ? Promise.resolve(currentWindow) : new Promise(() => {})),
    },
    i18n: fakeI18n(),
    sidebarAction: {setTitle: async ({windowId, title}) => sidebarTitles.push({windowId, title})},
    runtime: {
      sendMessage: async message => {
        messages.push(message);
        const result =
          message.method === "context.list" ? contexts : message.method === "context.bind" ? {saved: true} : [];
        return {ok: true, result};
      },
    },
  };
  const context = vm.createContext({
    document,
    browser,
    Node: Object,
    Intl,
    setTimeout,
    clearTimeout,
    window: {addEventListener: (type, listener) => windowListeners.push({type, listener}), innerHeight: 600},
    getComputedStyle: () => ({direction: "ltr"}),
    setInterval() {},
  });
  const html = readFileSync(join(__dirname, "../extension/sidebar.html"), "utf8");
  for (const file of [...html.matchAll(/<script src="([^"]+)"/g)].map(match => match[1])) {
    vm.runInContext(readFileSync(join(__dirname, "../extension", file), "utf8"), context, {filename: file});
  }
  const run = code => vm.runInContext(code, context);
  const tree = document.getElementById("tree");
  const changeStorage = async changes => {
    for (const [key, {newValue}] of Object.entries(changes)) stored[key] = newValue;
    for (const listener of storageListeners) listener(changes, "local");
    await new Promise(resolve => setImmediate(resolve));
  };
  return {run, document, stats, messages, tree, listeners, sidebarTitles, windowListeners, changeStorage};
}

test("the sidebar tree shows the stored density and dividers and follows changes", async () => {
  const {tree, changeStorage} = sidebar({stored: {"sidebarDensity.v1": "compact", "sidebarTabDividers.v1": true}});
  await settle();
  assert.equal(tree.dataset.density, "compact");
  assert.match(tree.className, /\btab-dividers\b/);
  await changeStorage({"sidebarDensity.v1": {newValue: "comfortable"}, "sidebarTabDividers.v1": {newValue: false}});
  assert.equal(tree.dataset.density, "comfortable");
  assert.doesNotMatch(tree.className, /\btab-dividers\b/);
});

test("the sidebar tree uses the default density and no dividers when nothing is stored", async () => {
  const {tree} = sidebar();
  await settle();
  assert.equal(tree.dataset.density, "default");
  assert.doesNotMatch(tree.className, /\btab-dividers\b/);
});

test("pinned shortcuts include collapsed descendants and track the active tab", () => {
  const {run, document, tree} = sidebar();
  const tabs = makeTabs(5);
  tabs[0].folded = true;
  tabs[1].pinned = true;
  tabs[1].favIconUrl = "https://example.com/favicon.ico";
  run(`renderTree(${JSON.stringify(tabs)})`);
  const section = document.getElementById("pinned-tabs");
  const shortcuts = document.getElementById("pinned-shortcuts");
  const button = shortcuts.firstChild;
  assert.equal(section.hidden, false);
  assert.equal(button.querySelector(".tab-title").textContent, "Tab 1");
  assert.equal(button.querySelector(".pin-icon"), null);
  assert.equal(button.querySelector("img").src, tabs[1].favIconUrl);
  assert.equal(treeItems(tree).length, 1);
  tabs[0].active = false;
  tabs[1].active = true;
  run(`refreshTree(${JSON.stringify(tabs)})`);
  assert.equal(shortcuts.firstChild, button);
  assert.equal(button.getAttribute("aria-current"), "true");
  tabs[0].folded = false;
  tabs[1].favIconUrl = "https://example.com/updated.ico";
  run(`refreshTree(${JSON.stringify(tabs)})`);
  const pinnedRow = treeItems(tree)[1].querySelector(".tab");
  assert.equal(pinnedRow.firstChild.className, "pin-icon");
  assert.equal(pinnedRow.querySelector("img").src, tabs[1].favIconUrl);
  assert.equal(button.querySelector("img").src, tabs[1].favIconUrl);
  assert.notEqual(button.querySelector("img"), pinnedRow.querySelector("img"));
  tabs[1].pinned = false;
  run(`refreshTree(${JSON.stringify(tabs)})`);
  assert.equal(section.hidden, true);
});

test("the row menu pins and duplicates, the pinned shortcut menu unpins, and New tab opens Firefox's new tab page", async () => {
  const {run, document, messages} = sidebar();
  const tabs = makeTabs(2);
  run(`windowId = 7; renderTree(${JSON.stringify(tabs)})`);
  const menu = document.getElementById("tab-menu");
  run('openTabMenu({preventDefault() {}}, tabsById.get("t0"), rowCache.get("t0").row)');
  await menu.children.find(button => button.textContent === "Pin tab").onclick();
  run(`renderTree(${JSON.stringify(tabs)})`);
  run('openTabMenu({preventDefault() {}}, tabsById.get("t0"), rowCache.get("t0").row)');
  await menu.children.find(button => button.textContent === "Duplicate tab").onclick();
  tabs[0].pinned = true;
  run(`renderTree(${JSON.stringify(tabs)})`);
  const shortcut = document.getElementById("pinned-shortcuts").firstChild;
  shortcut.oncontextmenu({preventDefault() {}});
  await menu.children.find(button => button.textContent === "Unpin tab").onclick();
  await document.getElementById("new-tab").onclick();
  const duplicate = messages.find(({method}) => method === "tab.duplicate");
  assert.deepEqual(Array.from(duplicate.params.tabIds), ["t0"]);
  assert.deepEqual(
    messages
      .filter(({method}) => method === "tab.pin" || method === "tab.open")
      .map(({method, params}) => [method, params.windowId, params.tabId, params.pinned, params.url]),
    [
      ["tab.pin", 7, "t0", true, undefined],
      ["tab.pin", 7, "t0", false, undefined],
      ["tab.open", 7, undefined, undefined, "about:newtab"],
    ],
  );
});

test("tab age badges hide and show with the Settings choice, and the row still tells when a tab was opened", async () => {
  const {run, tree, changeStorage} = sidebar({stored: {"sidebarShowTabAge.v1": false}});
  const tabs = makeTabs(1);
  tabs[0].openedAt = Date.now() - 3 * 3600000;
  run(`renderTree(${JSON.stringify(tabs)})`);
  await new Promise(resolve => setImmediate(resolve));
  const row = treeItems(tree)[0].querySelector(".tab");
  assert.ok(row.querySelector(".tab-age"));
  assert.match(tree.className, /\bhide-tab-age\b/);
  assert.match(row.title, /Opened/);
  await changeStorage({"sidebarShowTabAge.v1": {newValue: true}});
  assert.doesNotMatch(tree.className, /\bhide-tab-age\b/);
  await changeStorage({"sidebarShowTabAge.v1": {newValue: false}});
  assert.match(tree.className, /\bhide-tab-age\b/);
});

test("notes stay behind their icon by default, and each one opens and closes on its own", async () => {
  const page = sidebar();
  await settle();
  const tabs = makeTabs(3);
  tabs[0].note = "Read later";
  tabs[2].note = "Ask Ana";
  page.run(`renderTree(${JSON.stringify(tabs)})`);
  const notes = () => page.tree.querySelectorAll(".note-preview").map(note => [note.textContent, note.hidden]);
  assert.deepEqual(notes(), [
    ["Read later", true],
    ["Ask Ana", true],
  ]);
  assert.equal(page.tree.querySelectorAll(".note-marker").length, 2);
  assert.ok(
    page.tree.querySelectorAll(".note-marker").every(marker => !marker.textContent),
    "the toggle draws the same note icon as the note itself, in CSS, not the old ▤ glyph",
  );
  assert.ok(openMenu(page, "t0").labels.includes("Show note"));
  openMenu(page, "t0").choose("Show note");
  assert.deepEqual(notes(), [
    ["Read later", false],
    ["Ask Ana", true],
  ]);
  assert.ok(openMenu(page, "t0").labels.includes("Hide note"));
});

test("a note renders inside its tab's row, so the row's container holds both", async () => {
  const page = sidebar({stored: {"sidebarAlwaysShowNotes.v1": true}});
  await settle();
  const tabs = makeTabs(2);
  tabs[1].parentId = "t0";
  tabs[0].note = "Main repo";
  page.run(`renderTree(${JSON.stringify(tabs)})`);
  const [parent] = treeItems(page.tree);
  const [note] = page.tree.querySelectorAll(".note-preview");
  const row = parent.childNodes[0];
  assert.equal(row.className, "row");
  assert.equal(note.parentNode, row);
  assert.deepEqual(
    parent.childNodes.map(node => node.className),
    ["row", "tree-branch"],
  );
  assert.equal(parent.getAttribute("aria-describedby"), "note-t0");

  page.messages.length = 0;
  page.tree.onclick({target: note});
  await settle();
  assert.deepEqual(
    page.messages.filter(({method}) => method === "tab.focus").map(({params}) => params.tabId),
    ["t0"],
    "clicking the note switches to its tab, like the rest of the row",
  );
});

test("a note looks and drags like the rest of its row: same tooltip, pointer, no text selection", async () => {
  const page = sidebar({stored: {"sidebarAlwaysShowNotes.v1": true}});
  await settle();
  const tabs = makeTabs(6);
  tabs[0].note = "Main repo";
  tabs[5].note = "Move me";
  page.run(`renderTree(${JSON.stringify(tabs)})`);
  const rowOf = id => page.run(`rowCache.get("${id}").row`);
  const noteOf = id => rowOf(id).querySelector(".note-preview");
  const titleOf = id => rowOf(id).querySelector(".tab");

  assert.equal(noteOf("t0").title, titleOf("t0").title);
  assert.equal(noteOf("t0").draggable, true);
  const css = readFileSync(join(__dirname, "../extension/sidebar.css"), "utf8");
  const rule = css.match(/\n\.note-preview \{([^}]*)\}/)[1];
  assert.match(rule, /cursor: pointer;/);
  assert.match(rule, /user-select: none;/);

  const data = new Map();
  const dragImages = [];
  const dataTransfer = {
    setData: (type, value) => data.set(type, value),
    setDragImage: (element, x, y) => dragImages.push({element, x, y}),
  };
  page.tree.ondragstart({target: noteOf("t5"), clientX: 30, clientY: 40, dataTransfer});
  assert.equal(data.get("application/x-context-tree-tab"), "t5");
  assert.deepEqual(
    dragImages.map(({element}) => element),
    [titleOf("t5")],
    "the drag image is the tab's title line, as when the drag starts there",
  );
  for (const clientX of [-40, 500]) {
    page.tree.ondragstart({target: noteOf("t5"), clientX, clientY: 40, dataTransfer});
  }
  assert.deepEqual(
    dragImages.map(({x}) => x),
    [30, 0, 200],
    "a grab beside or past the title keeps the cursor on the drag image",
  );

  page.messages.length = 0;
  const over = {target: noteOf("t0"), clientY: 14, dataTransfer, preventDefault() {}};
  page.tree.ondragover(over);
  assert.equal(rowOf("t0").dataset.dropTarget, "inside");
  page.tree.ondrop(over);
  await settle();
  assert.deepEqual(
    page.messages
      .filter(({method}) => method === "tab.place")
      .map(({params: {tabId, targetId, position}}) => ({tabId, targetId, position})),
    [{tabId: "t5", targetId: "t0", position: "inside"}],
  );

  page.run("toggleSelectionMode()");
  assert.equal(noteOf("t0").draggable, false, "selection mode turns dragging off for the whole row");
  data.clear();
  page.tree.ondragstart({target: noteOf("t0"), clientX: 0, clientY: 0, dataTransfer});
  assert.equal(data.size, 0);
});

test("dragging from the title line keeps the browser's own drag image", async () => {
  const page = sidebar();
  await settle();
  page.run(`renderTree(${JSON.stringify(makeTabs(2))})`);
  const dragImages = [];
  const dataTransfer = {setData() {}, setDragImage: element => dragImages.push(element)};
  const title = page.run(`rowCache.get("t1").row`).querySelector(".tab-title");
  page.tree.ondragstart({target: title, clientX: 0, clientY: 0, dataTransfer});
  assert.equal(page.run("draggedTabId"), "t1");
  assert.deepEqual(dragImages, []);
});

test("Always show notes shows every note under its row without icons or per-tab toggles, and follows changes", async () => {
  const page = sidebar({stored: {"sidebarAlwaysShowNotes.v1": true}});
  await settle();
  const tabs = makeTabs(3);
  tabs[0].note = "Read later";
  tabs[2].note = "Ask Ana\nabout the draft";
  page.run(`renderTree(${JSON.stringify(tabs)})`);
  const notes = () => page.tree.querySelectorAll(".note-preview").map(note => [note.textContent, note.hidden]);
  const items = treeItems(page.tree);
  assert.deepEqual(notes(), [
    ["Read later", false],
    ["Ask Ana\nabout the draft", false],
  ]);
  assert.equal(page.tree.querySelectorAll(".note-marker").length, 0);
  assert.equal(items[0].getAttribute("aria-describedby"), "note-t0");
  assert.equal(items[2].getAttribute("aria-describedby"), "note-t2");
  const labels = openMenu(page, "t0").labels;
  assert.ok(!labels.includes("Show note") && !labels.includes("Hide note"), labels.join());
  assert.ok(labels.includes("Edit note…"));
  page.run('focusRow("t2")');
  assert.equal(page.document.activeElement, items[2]);

  await page.changeStorage({"sidebarAlwaysShowNotes.v1": {newValue: false}});
  assert.deepEqual(notes(), [
    ["Read later", true],
    ["Ask Ana\nabout the draft", true],
  ]);
  assert.equal(page.tree.querySelectorAll(".note-marker").length, 2);
  assert.equal(items[2].getAttribute("aria-describedby"), null);
  assert.equal(page.document.activeElement, items[2], "focus stays on the row when its note hides");

  openMenu(page, "t0").choose("Show note");
  page.run('focusRow("t2")');
  await page.changeStorage({"sidebarAlwaysShowNotes.v1": {newValue: true}});
  assert.deepEqual(notes(), [
    ["Read later", false],
    ["Ask Ana\nabout the draft", false],
  ]);
  assert.equal(page.tree.querySelectorAll(".note-marker").length, 0);
  assert.equal(page.document.activeElement, items[2], "focus stays on the row when its note shows");
  await page.changeStorage({"sidebarAlwaysShowNotes.v1": {newValue: false}});
  assert.deepEqual(
    notes().map(([, hidden]) => hidden),
    [true, true],
    "turning the setting off hides every note, including ones opened before",
  );
});

test("tab age badges show by default", async () => {
  const {tree} = sidebar();
  await new Promise(resolve => setImmediate(resolve));
  assert.doesNotMatch(tree.className, /\bhide-tab-age\b/);
});

test("a row's tooltip tells when a background tab was last viewed", () => {
  const {run, tree} = sidebar();
  const tabs = makeTabs(2);
  tabs[0].lastUsedAt = Date.UTC(2026, 0, 15, 12);
  tabs[1].openedAt = Date.UTC(2026, 0, 14, 9);
  tabs[1].lastUsedAt = Date.UTC(2026, 0, 15, 11, 30);
  run(`renderTree(${JSON.stringify(tabs)})`);
  const [active, background] = treeItems(tree).map(item => item.querySelector(".tab").title);
  assert.doesNotMatch(active, /Last viewed/);
  assert.match(background, /^Tab 1 · Opened .+ · Last viewed .+$/);
  tabs[1].lastUsedAt = Date.UTC(2026, 0, 15, 12, 30);
  run(`refreshTree(${JSON.stringify(tabs)})`);
  assert.notEqual(treeItems(tree)[1].querySelector(".tab").title, background, "a new view updates the tooltip");
});

const SEPARATOR = "---";

function openMenu({run, document}, id) {
  run(`openTabMenu({preventDefault() {}}, tabsById.get("${id}"), rowCache.get("${id}").row)`);
  const menu = document.getElementById("tab-menu");
  return {
    menu,
    labels: menu.children.map(item => (item.tagName === "HR" ? SEPARATOR : item.textContent)),
    choose: label => menu.children.find(item => item.textContent === label).onclick(),
  };
}

test("the tab menu follows Firefox's order in sections", () => {
  const page = sidebar();
  const tabs = makeTabs(5);
  tabs[0].note = "Read later";
  page.run(`renderTree(${JSON.stringify(tabs)})`);
  assert.deepEqual(openMenu(page, "t0").labels, [
    "New tab below",
    SEPARATOR,
    "Reload tab",
    "Mute tab",
    "Pin tab",
    "Unload tab",
    "Duplicate tab",
    SEPARATOR,
    "Rename tab…",
    "Edit note…",
    "Show note",
    SEPARATOR,
    "Move tab to…",
    "Move branch to…",
    "Copy URL",
    "Copy Markdown link",
    "Select tab",
    SEPARATOR,
    "Close tab",
    "Close branch",
    "Reopen closed tab",
  ]);
  page.run('selection.add("t1"); selection.add("t2"); renderTree(lastTree)');
  assert.deepEqual(openMenu(page, "t1").labels, [
    "New tab below",
    SEPARATOR,
    "Reload selected tabs",
    "Mute selected tabs",
    "Pin tab",
    "Unload selected tabs",
    "Duplicate selected tabs",
    SEPARATOR,
    "Add note…",
    SEPARATOR,
    "Move selected tabs to…",
    "Copy URLs",
    "Copy Markdown links",
    "Deselect tab",
    SEPARATOR,
    "Close selected tabs",
    "Reopen closed tab",
  ]);
});

test("every menu action has a section, and separators never lead, trail, or double when items are hidden", () => {
  const page = sidebar();
  const actions = page.run("TAB_ACTIONS.filter(entry => entry.menu).map(entry => entry.id).sort().join()");
  assert.equal(page.run("SIDEBAR_MENU_SECTIONS.flat().sort().join()"), actions);
  page.run(`renderTree(${JSON.stringify(makeTabs(5))});
    var menus = new Map(TAB_ACTIONS.map(entry => [entry.id, entry.menu]));`);
  const count = page.run("SIDEBAR_MENU_SECTIONS.length");
  for (let mask = 0; mask < 1 << count; mask++) {
    page.run(`var hidden = new Set(SIDEBAR_MENU_SECTIONS.filter((_, index) => ${mask} & (1 << index)).flat());
      for (const entry of TAB_ACTIONS) entry.menu = hidden.has(entry.id) ? () => null : menus.get(entry.id);`);
    const shown = Array.from({length: count}, (_, index) => !(mask & (1 << index))).filter(Boolean).length;
    const sections = openMenu(page, "t0").labels.join("|").split(SEPARATOR);
    assert.equal(sections.length, Math.max(1, shown));
    assert.ok(shown === 0 || sections.every(section => /[a-z]/i.test(section)), `no empty section for ${mask}`);
  }
});

test("menu keys skip separators and disabled items, wrap around, and Escape returns focus to the row", () => {
  const page = sidebar();
  page.run(`renderTree(${JSON.stringify(makeTabs(5))})`);
  const {menu, labels} = openMenu(page, "t0");
  const press = key => {
    menu.onkeydown({key, preventDefault() {}});
    return page.document.activeElement.textContent;
  };
  // t0 is the active tab, which Firefox cannot unload.
  const reachable = labels.filter(label => label !== SEPARATOR && label !== "Unload tab");
  assert.equal(page.document.activeElement.textContent, reachable[0]);
  assert.deepEqual(
    reachable.map(() => press("ArrowDown")),
    [...reachable.slice(1), reachable[0]],
  );
  assert.equal(press("ArrowUp"), reachable.at(-1));
  assert.equal(press("Home"), reachable[0]);
  assert.equal(press("End"), reachable.at(-1));
  press("Escape");
  assert.equal(menu.hidden, true);
  assert.equal(page.document.activeElement.dataset.tabId, "t0");
});

test("New tab below, Reload, Mute, and Reopen closed tab act on the clicked tab or the selection", async () => {
  const page = sidebar();
  const tabs = makeTabs(5);
  tabs[2].muted = true;
  const windowId = 7;
  page.run(`windowId = ${windowId}`);
  const sent = async (id, label) => {
    page.run(`renderTree(${JSON.stringify(tabs)})`);
    page.messages.length = 0;
    await openMenu(page, id).choose(label);
    const {method, params} = structuredClone(page.messages[0]);
    return [method, params];
  };
  assert.deepEqual(await sent("t1", "New tab below"), ["tab.open", {windowId, url: "about:newtab", afterId: "t1"}]);
  assert.deepEqual(await sent("t0", "Reload tab"), ["tab.reload", {windowId, tabIds: ["t0"]}]);
  assert.deepEqual(await sent("t1", "Mute tab"), ["tab.mute", {windowId, tabIds: ["t1"], muted: true}]);
  assert.deepEqual(await sent("t2", "Unmute tab"), ["tab.mute", {windowId, tabIds: ["t2"], muted: false}]);
  assert.deepEqual(await sent("t1", "Reopen closed tab"), ["tab.closed.restore", {windowId, latest: true}]);

  const select = 'selection.add("t1"); selection.add("t2")';
  const tabIds = ["t1", "t2"];
  const selected = async (id, label) => {
    page.run(`renderTree(${JSON.stringify(tabs)}); ${select}`);
    return await sent(id, label);
  };
  assert.deepEqual(await selected("t1", "Reload selected tabs"), ["tab.reload", {windowId, tabIds}]);
  assert.deepEqual(await selected("t1", "Mute selected tabs"), ["tab.mute", {windowId, tabIds, muted: true}]);
  assert.deepEqual(
    await selected("t2", "Unmute selected tabs"),
    ["tab.mute", {windowId, tabIds, muted: false}],
    "like Firefox, the clicked tab decides for a mixed selection",
  );
  const below = await selected("t2", "New tab below");
  assert.deepEqual(below, ["tab.open", {windowId, url: "about:newtab", afterId: "t2"}]);
});

test("the tab menu reflects mute and active changes that leave the rows as they are", () => {
  const page = sidebar();
  const tabs = makeTabs(5);
  page.run(`renderTree(${JSON.stringify(tabs)})`);
  tabs[0].active = false;
  tabs[1].active = true;
  tabs[1].muted = true;
  page.run(`refreshTree(${JSON.stringify(tabs)})`);
  const unload = id => openMenu(page, id).menu.children.find(item => item.textContent === "Unload tab");
  assert.ok(openMenu(page, "t1").labels.includes("Unmute tab"));
  assert.equal(unload("t0").disabled, false);
  assert.equal(unload("t1").disabled, true);
});

function namedTabs() {
  const tabs = makeTabs(3).map(tab => ({...tab, pageTitle: tab.title, label: null}));
  Object.assign(tabs[1], {title: "Budget", label: "Budget", pageTitle: "Q3 spreadsheet - Sheets"});
  return tabs;
}

test("a named tab shows its name, keeps the page title in its tooltip, and search finds it by either", () => {
  const page = sidebar();
  page.run(`renderTree(${JSON.stringify(namedTabs())})`);
  const named = treeItems(page.tree)[1];
  assert.equal(named.querySelector(".tab-title").textContent, "Budget");
  assert.match(named.querySelector(".tab").title, /^Budget · Page title: Q3 spreadsheet - Sheets · /);
  assert.equal(named.getAttribute("aria-label"), "Budget");
  assert.match(named.getAttribute("aria-description"), /Page title: Q3 spreadsheet - Sheets/);
  assert.doesNotMatch(treeItems(page.tree)[0].querySelector(".tab").title, /Page title/);

  const filter = page.document.getElementById("filter");
  for (const query of ["spreadsheet", "budget"]) {
    filter.value = query;
    page.run("renderTree(lastTree)");
    assert.deepEqual(
      treeItems(page.tree).map(item => item.dataset.tabId),
      ["t0", "t1"],
      `"${query}" finds the named tab under its parent`,
    );
  }
});

test("Rename tab… opens a dialog with the name, saves a new one, and Use page title removes it", async () => {
  const page = sidebar();
  const tabs = namedTabs();
  page.run(`windowId = 7; renderTree(${JSON.stringify(tabs)})`);
  const get = id => page.document.getElementById(id);
  const dialog = get("tab-name-dialog");
  dialog.showModal = () => {
    dialog.open = true;
  };
  dialog.close = () => {
    dialog.open = false;
  };
  // Each save re-renders from the background, which this page answers with no tabs.
  const menu = id => {
    page.run(`renderTree(${JSON.stringify(tabs)})`);
    return openMenu(page, id);
  };
  const sent = () => page.messages.filter(({method}) => method === "tab.name.set").map(({params}) => params);

  await menu("t1").choose("Rename tab…");
  assert.equal(dialog.open, true);
  assert.equal(get("tab-name").value, "Budget");
  assert.equal(get("tab-name-page").textContent, "Page title: Q3 spreadsheet - Sheets");
  assert.equal(get("clear-tab-name").hidden, false);
  get("tab-name").value = "Quarterly budget";
  await get("tab-name-form").onsubmit({preventDefault() {}});
  assert.equal(dialog.open, false);
  assert.deepEqual(structuredClone(sent()), [{windowId: 7, tabId: "t1", name: "Quarterly budget"}]);

  await menu("t1").choose("Rename tab…");
  await get("clear-tab-name").onclick();
  assert.equal(dialog.open, false);
  assert.deepEqual(structuredClone(sent().at(-1)), {windowId: 7, tabId: "t1", name: ""});

  assert.equal(get("status").textContent, "The tab shows its page title again.");

  await menu("t0").choose("Rename tab…");
  assert.equal(get("tab-name").value, "Tab 0", "an unnamed tab starts from its page title");
  assert.equal(get("clear-tab-name").hidden, true);
  get("cancel-tab-name").onclick();
  assert.equal(dialog.open, false);

  await menu("t0").choose("Rename tab…");
  await get("tab-name-form").onsubmit({preventDefault() {}});
  assert.equal(get("status").textContent, "", "an unnamed tab saved unchanged reports nothing");

  page.run(`renderTree(${JSON.stringify(tabs)}); selection.add("t0"); selection.add("t1")`);
  assert.ok(!openMenu(page, "t1").labels.includes("Rename tab…"), "a name belongs to one tab");
});

test("rows of tabs that play sound or are muted show a speaker that mutes or unmutes the tab", async () => {
  const page = sidebar();
  const tabs = makeTabs(4).map(tab => ({...tab, audible: false, muted: false}));
  Object.assign(tabs[1], {audible: true});
  Object.assign(tabs[2], {muted: true});
  Object.assign(tabs[3], {audible: true, muted: true});
  page.run(`windowId = 7; renderTree(${JSON.stringify(tabs)})`);
  const speaker = index => treeItems(page.tree)[index].firstChild.querySelector(".audio-toggle");
  assert.equal(speaker(0), null);
  assert.deepEqual(
    [1, 2, 3].map(index => [speaker(index).dataset.muted, speaker(index).title]),
    [
      ["false", "Mute tab"],
      ["true", "Unmute tab"],
      ["true", "Unmute tab"],
    ],
  );
  assert.equal(speaker(1).tabIndex, -1, "keyboard users mute from the tab menu");
  assert.match(treeItems(page.tree)[1].getAttribute("aria-description"), /Playing audio/);
  assert.match(treeItems(page.tree)[2].getAttribute("aria-description"), /Muted/);

  page.messages.length = 0;
  page.tree.onclick({target: speaker(1)});
  page.tree.onclick({target: speaker(2)});
  await settle();
  assert.deepEqual(
    page.messages.filter(({method}) => method === "tab.mute").map(({params}) => structuredClone(params)),
    [
      {windowId: 7, tabIds: ["t1"], muted: true},
      {windowId: 7, tabIds: ["t2"], muted: false},
    ],
  );

  tabs[1].muted = true;
  tabs[2].muted = false;
  page.run(`refreshTree(${JSON.stringify(tabs)})`);
  assert.equal(speaker(1).dataset.muted, "true", "a refresh shows the new state");
  assert.equal(speaker(2), null, "an unmuted silent tab has no speaker");
});

test("pinned shortcuts show when their tab plays sound or is muted", () => {
  const page = sidebar();
  const tabs = makeTabs(2).map(tab => ({...tab, pinned: true, audible: false, muted: false}));
  tabs[0].audible = true;
  page.run(`renderTree(${JSON.stringify(tabs)})`);
  const shortcuts = page.document.getElementById("pinned-shortcuts").children;
  assert.equal(shortcuts[0].querySelector(".audio-icon").dataset.muted, "false");
  assert.equal(shortcuts[0].getAttribute("aria-description"), "Playing audio");
  assert.equal(shortcuts[1].getAttribute("aria-description"), null);
  assert.equal(shortcuts[1].querySelector(".audio-icon"), null);
  tabs[0].muted = true;
  page.run(`refreshTree(${JSON.stringify(tabs)})`);
  assert.equal(shortcuts[0].querySelector(".audio-icon").dataset.muted, "true");
});

test("the palette button opens every scope in its window and shows why it could not", async () => {
  const {run, document} = sidebar();
  run(`windowId = 7; var requested;
    globalThis.openPalette = async (...args) => { requested = args.join(); throw new Error("Another panel is open"); }`);
  document.getElementById("open-commands").onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(run("requested"), "7,all");
  assert.equal(document.getElementById("status").textContent, "Another panel is open");
});

test("the sidebar title follows the current window's saved context name", async () => {
  const current = {id: "work", windowId: 7, name: "Work"};
  const contexts = [{id: "other", windowId: 8, name: "Other"}, current];
  const {run, document, sidebarTitles} = sidebar({contexts});
  run("windowId = 7");
  await run("render()");
  const heading = document.getElementById("context-name");
  const name = document.getElementById("name");
  assert.equal(heading.textContent, "Work");
  assert.equal(name.value, "Work");
  run("setRenaming(true)");
  assert.equal(document.getElementById("name-form").hidden, false);
  name.value = "Unsaved draft";
  await run("render()");
  current.name = "Renamed";
  await run("render()");
  assert.equal(name.value, "Unsaved draft");
  assert.equal(heading.textContent, "Renamed");
  run("setRenaming(false)");
  assert.equal(name.value, "Renamed");
  assert.equal(document.getElementById("context-view").hidden, false);
  contexts.pop();
  await run("render()");
  assert.equal(heading.textContent, "Unnamed window");
  assert.equal(document.getElementById("park").disabled, true);
  assert.deepEqual(sidebarTitles, [
    {windowId: 7, title: "Work"},
    {windowId: 7, title: "Renamed"},
    {windowId: 7, title: null},
  ]);
});

for (const [stored, asked] of [
  [{}, true],
  [{"askBeforeParking.v1": false}, false],
]) {
  test(`the Park button ${asked ? "asks first by default" : "parks at once when Ask before parking is off"} (#74)`, async () => {
    const {run, messages} = sidebar({contexts: [{id: "work", windowId: 7, name: "Work"}], stored});
    run("windowId = 7");
    await run("render()");
    const questions = [];
    run("window").confirm = question => {
      questions.push(question);
      return false;
    };
    await run("saveContext(true)");
    assert.equal(questions.length, asked ? 1 : 0);
    assert.deepEqual(
      messages.filter(message => message.method === "context.park").map(message => structuredClone(message.params)),
      asked ? [] : [{windowId: 7, name: "Work"}],
    );
  });
}

test("Move to… lists open then parked contexts by recent use, and an update while it is open moves nothing", async () => {
  const contexts = [
    {id: "p-old", name: "Plan trip", windowId: null, tabs: 1, lastUsedAt: 10},
    {id: "o-old", name: "My plan", windowId: 8, tabs: 1, lastUsedAt: 20},
    {id: "here", name: "Here plan", windowId: 7, tabs: 2, lastUsedAt: 99},
    {id: "p-new", name: "Plan garden", windowId: null, tabs: 1, lastUsedAt: 90},
    {id: "o-new", name: "Plan work", windowId: 9, tabs: 1, lastUsedAt: 30},
  ];
  const {run, document, messages} = sidebar({contexts});
  const list = document.getElementById("move-context");
  const search = document.getElementById("move-search");
  const dialog = document.getElementById("move-dialog");
  dialog.showModal = dialog.close = () => {};
  const names = () => list.children.map(option => option.children[0].textContent);
  const highlighted = () =>
    list.children.find(option => option.getAttribute("aria-selected") === "true").children[0].textContent;
  const key = name => search.onkeydown({key: name, preventDefault() {}});
  run("windowId = 7");
  await run("render()");
  run('showMoveDialog([{id: "t1"}])');
  assert.deepEqual(names(), ["Plan work", "My plan", "Plan garden", "Plan trip"]);
  assert.equal(highlighted(), "Plan work");

  search.value = "plan";
  search.oninput();
  const found = ["Plan work", "Plan garden", "Plan trip", "My plan", "New context “plan”"];
  assert.deepEqual(names(), found);

  key("ArrowDown");
  contexts[0].lastUsedAt = 1000;
  await run("render()");
  assert.deepEqual(names(), found);
  assert.equal(highlighted(), "Plan garden");
  key("Enter");
  assert.equal(messages.find(message => message.method === "tab.move").params.contextId, "p-new");

  run('showMoveDialog([{id: "t1"}])');
  assert.deepEqual(names(), ["Plan work", "My plan", "Plan trip", "Plan garden"], "reopening uses the latest order");
});

test("saving a name from the edit field binds the context and closes the editor", async () => {
  const contexts = [];
  const {run, document, messages} = sidebar({contexts});
  run("windowId = 7");
  await run("render()");
  run("setRenaming(true)");
  document.getElementById("name").value = "  Research ";
  contexts.push({id: "r", windowId: 7, name: "Research"});
  await run("saveContext(false)");
  const bind = messages.find(message => message.method === "context.bind");
  assert.deepEqual([bind.params.windowId, bind.params.name], [7, "Research"]);
  assert.equal(document.getElementById("name-form").hidden, true);
  assert.equal(document.getElementById("context-name").textContent, "Research");
});

test("slash focuses the sidebar search unless the user is typing", () => {
  const {document, windowListeners} = sidebar();
  const keydown = event => {
    let prevented = false;
    for (const {type, listener} of windowListeners) {
      if (type === "keydown")
        listener({
          key: "/",
          target: event.target,
          ...event,
          preventDefault: () => {
            prevented = true;
          },
          stopPropagation() {},
        });
    }
    return prevented;
  };
  const filter = document.getElementById("filter");
  document.querySelector = () => null;
  const row = {closest: () => null};
  const field = {closest: () => ({})};
  assert.equal(keydown({target: field}), false);
  assert.notEqual(document.activeElement, filter);
  assert.equal(keydown({target: row, metaKey: true}), false);
  assert.equal(keydown({target: row}), true);
  assert.equal(document.activeElement, filter);
  document.activeElement = null;
  document.querySelector = selector => (selector === "dialog[open]" ? {} : null);
  assert.equal(keydown({target: row}), false);
});

// Builds `count` tabs as nested branches of five: each root has four children.
function makeTabs(count) {
  return Array.from({length: count}, (_, index) => ({
    id: `t${index}`,
    parentId: index % 5 === 0 ? null : `t${index - (index % 5)}`,
    folded: false,
    title: `Tab ${index}`,
    url: `https://example.com/${index}`,
    pinned: false,
    discarded: false,
    group: false,
    openedAt: null,
    favIconUrl: null,
    note: "",
    active: index === 0,
  }));
}

function treeItems(tree) {
  return tree.querySelectorAll('[role="treeitem"]');
}

test("the tab list is an ARIA tree with levels, expansion state, and one tab stop", () => {
  const {run, tree} = sidebar();
  run(`renderTree(${JSON.stringify(makeTabs(10))})`);
  const items = treeItems(tree);
  assert.equal(items.length, 10);
  assert.equal(items[0].getAttribute("aria-level"), "1");
  assert.equal(items[1].getAttribute("aria-level"), "2");
  assert.equal(items[0].getAttribute("aria-expanded"), "true");
  assert.equal(items[1].getAttribute("aria-expanded"), null);
  assert.equal(items[0].getAttribute("aria-current"), "true");
  assert.equal(items[0].getAttribute("aria-label"), "Tab 0");
  assert.equal(items[0].getAttribute("aria-selected"), null);
  assert.equal(items[0].parentNode, tree);
  assert.equal(items[1].parentNode.getAttribute("role"), "group");
  assert.deepEqual(
    items.filter(item => item.getAttribute("tabindex") === "0").map(item => item.dataset.tabId),
    ["t0"],
  );
  for (const button of tree.querySelectorAll("button")) {
    assert.equal(button.tabIndex, -1);
    assert.equal(button.getAttribute("aria-hidden"), "true");
  }
});

test("folded branches announce hidden tabs and selection mode exposes aria-selected", () => {
  const {run, tree} = sidebar();
  const tabs = makeTabs(10);
  tabs[5].folded = true;
  run(`renderTree(${JSON.stringify(tabs)})`);
  const folded = treeItems(tree).find(item => item.dataset.tabId === "t5");
  assert.equal(folded.getAttribute("aria-expanded"), "false");
  assert.equal(folded.getAttribute("aria-label"), "Tab 5, 4 hidden tabs");
  assert.equal(treeItems(tree).length, 6);
  run(`setSelectionMode(true); toggleTab("t1")`);
  assert.equal(tree.getAttribute("aria-multiselectable"), "true");
  const items = treeItems(tree);
  assert.equal(items.find(item => item.dataset.tabId === "t1").getAttribute("aria-selected"), "true");
  assert.equal(items.find(item => item.dataset.tabId === "t2").getAttribute("aria-selected"), "false");
});

test("arrow keys move focus, Right expands a folded branch, and Delete closes", async () => {
  const {run, tree, document, messages} = sidebar();
  const tabs = makeTabs(10);
  tabs[5].folded = true;
  run(`renderTree(${JSON.stringify(tabs)})`);
  const item = id => treeItems(tree).find(entry => entry.dataset.tabId === id);
  const press = (target, key, extra = {}) => {
    let prevented = false;
    tree.onkeydown({
      key,
      target,
      preventDefault: () => {
        prevented = true;
      },
      ...extra,
    });
    return prevented;
  };
  item("t0").focus();
  assert.equal(press(item("t0"), "ArrowDown"), true);
  assert.equal(document.activeElement, item("t1"));
  assert.equal(item("t1").getAttribute("tabindex"), "0");
  assert.equal(item("t0").getAttribute("tabindex"), "-1");
  press(item("t1"), "End");
  assert.equal(document.activeElement, item("t5"));
  press(item("t5"), "ArrowRight");
  press(item("t5"), "Delete");
  await new Promise(resolve => setImmediate(resolve));
  const calls = messages
    .filter(message => message.v === 1)
    .map(({method, params}) => [method, params.tabId ?? params.tabIds]);
  assert.equal(
    JSON.stringify(calls.slice(0, 2)),
    JSON.stringify([
      ["tab.fold", "t5"],
      ["tab.close", ["t5"]],
    ]),
  );
  assert.equal(messages[0].params.folded, false);
  assert.equal(press(item("t5"), "Tab"), false);
});

test("a single title change rebuilds one row and keeps focus on the same tree item", () => {
  const {run, tree, document, stats} = sidebar();
  const tabs = makeTabs(500);
  run(`renderTree(${JSON.stringify(tabs)})`);
  const initial = stats.created;
  assert.ok(initial >= 500 * 5, `initial render created ${initial} elements`);
  const focused = treeItems(tree)[42];
  focused.focus();
  tabs[42].title = "Renamed";
  stats.created = stats.inserted = stats.removed = 0;
  run(`renderTree(${JSON.stringify(tabs)})`);
  // One row: li content (div.row, div.tab, title span, close button) plus nothing else.
  assert.ok(stats.created <= 6, `update created ${stats.created} elements`);
  assert.ok(stats.inserted <= 6, `update inserted ${stats.inserted} nodes`);
  assert.equal(document.activeElement, focused);
  assert.equal(focused.getAttribute("aria-label"), "Renamed");
  assert.equal(treeItems(tree).length, 500);

  // Moving a branch reorders existing rows without creating any.
  stats.created = 0;
  tabs.push(...tabs.splice(0, 5));
  run(`renderTree(${JSON.stringify(tabs)})`);
  assert.equal(stats.created, 0);
  assert.equal(tree.childNodes.at(-1).dataset.tabId, "t0");
});

test("closing the focused row moves focus to its neighbour", () => {
  const {run, tree, document} = sidebar();
  const tabs = makeTabs(10);
  run(`renderTree(${JSON.stringify(tabs)})`);
  const items = treeItems(tree);
  items[2].focus();
  run(`focusedId = "t2"; focusNeighbor("t2")`);
  run(`renderTree(${JSON.stringify(tabs.filter(tab => tab.id !== "t2"))})`);
  assert.equal(document.activeElement.dataset.tabId, "t3");
  assert.equal(document.activeElement.getAttribute("tabindex"), "0");
});

test("rendering 2000 tabs stays within a frame budget on repeat updates", t => {
  const {run, stats} = sidebar();
  const tabs = makeTabs(2000);
  const source = JSON.stringify(tabs);
  let started = process.hrtime.bigint();
  run(`renderTree(${source})`);
  const first = Number(process.hrtime.bigint() - started) / 1e6;
  tabs[1000].title = "Changed";
  const changed = JSON.stringify(tabs);
  stats.created = 0;
  started = process.hrtime.bigint();
  run(`renderTree(${changed})`);
  const repeat = Number(process.hrtime.bigint() - started) / 1e6;
  assert.ok(stats.created <= 6);
  // Generous bound for slow CI machines; locally this is a few milliseconds.
  assert.ok(repeat < 250, `repeat render took ${repeat.toFixed(1)} ms (first ${first.toFixed(1)} ms)`);
  t.diagnostic(`2000 tabs: first ${first.toFixed(1)} ms, update ${repeat.toFixed(1)} ms`);
});

test("startup registers a valid tabs.onUpdated filter and requests the first render", async () => {
  const {messages, listeners} = sidebar({currentWindow: {id: 7}});
  await new Promise(resolve => setTimeout(resolve, 120));
  const updated = listeners.find(item => item.name === "onUpdated");
  assert.ok(updated, "tabs.onUpdated listener registered");
  assert.equal(updated.filter.windowId, 7);
  assert.ok(updated.filter.properties.includes("mutedInfo"), "the menu's Mute label follows Firefox");
  assert.ok(updated.filter.properties.includes("audible"), "rows show when a tab starts or stops playing sound");
  assert.ok(
    messages.some(message => message.method === "tree.get"),
    "first render requested the tree",
  );
});
