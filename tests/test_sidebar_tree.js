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
const {sessionStorage} = require("./helpers/session-storage");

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
  const stats = {now: 5000, created: 0, inserted: 0, removed: 0, attributes: 0};
  const document = {
    activeElement: null,
    hasFocus: () => false,
    querySelector: () => null,
    documentElement: {clientWidth: 240},
    listeners: [],
    addEventListener: (type, listener) => document.listeners.push({type, listener}),
    elementFromPoint: () => null,
  };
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
      this.style = {
        setProperty: (name, value) => {
          this.style[name] = value;
        },
      };
      this.className = "";
      this.classList = {
        contains: name => this.className.split(/\s+/).includes(name),
        add: name => {
          this.className += ` ${name}`;
        },
        remove: name => {
          this.className = this.className
            .split(/\s+/)
            .filter(item => item && item !== name)
            .join(" ");
        },
        toggle: (name, force) => {
          const names = this.className.split(/\s+/).filter(item => item && item !== name);
          this.className = ((force ?? !this.className.split(/\s+/).includes(name)) ? [...names, name] : names).join(
            " ",
          );
        },
      };
      this.value = "";
      this.clientWidth = 0;
      this.listeners = {};
    }
    addEventListener(type, listener) {
      this.listeners[type] = [...(this.listeners[type] ?? []), listener];
    }
    get id() {
      return this.getAttribute("id") ?? "";
    }
    set id(value) {
      this.attrs.set("id", value);
    }
    get textContent() {
      return (this.text ?? "") + this.childNodes.map(child => child.textContent).join("");
    }
    set textContent(value) {
      for (const node of [...this.childNodes]) node.remove();
      this.text = String(value);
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
    // A note's lines are 16 px high, and a clamped note shows three of them.
    get noteHeight() {
      return this.className === "note-text" ? 16 * this.textContent.split("\n").length : undefined;
    }
    get scrollHeight() {
      return this.noteHeight ?? 200;
    }
    get clientHeight() {
      if (this.className === "note-more") return 16;
      const clamped = this.parentNode?.className.split(" ").includes("clamped");
      return clamped ? Math.min(48, this.noteHeight) : this.noteHeight;
    }
    get children() {
      return this.childNodes;
    }
    get firstElementChild() {
      return this.childNodes[0] ?? null;
    }
    get lastElementChild() {
      return this.childNodes.at(-1) ?? null;
    }
    get nextElementSibling() {
      return this.nextSibling;
    }
    get previousElementSibling() {
      const siblings = this.parentNode?.childNodes ?? [];
      return siblings[siblings.indexOf(this) - 1] ?? null;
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
      stats.attributes++;
      this.attrs.set(name, String(value));
    }
    removeAttribute(name) {
      stats.attributes++;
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
      for (const node of nodes) {
        const text = typeof node === "string" && new FakeElement("#text");
        if (text) text.textContent = node;
        this.insertBefore(text || node, null);
      }
    }
    replaceChildren(...nodes) {
      for (const node of [...this.childNodes]) node.remove();
      this.text = "";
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
    // Text is 7 px a character wide.
    getBoundingClientRect() {
      return {left: 0, top: 0, bottom: 28, height: 28, width: this.textContent.length * 7};
    }
  }
  document.body = new FakeElement("body");
  document.activeElement = document.body;
  const main = new FakeElement("main");
  document.body.append(main);
  const ids = new Map();
  document.getElementById = id => {
    if (!ids.has(id)) {
      const element = new FakeElement(id === "tree" ? "ul" : "div");
      element.id = id;
      if (id === "tree") main.append(element);
      ids.set(id, element);
    }
    return ids.get(id);
  };
  document.createTextNode = text => {
    const node = new FakeElement("#text");
    node.textContent = text;
    return node;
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
  "groupId",
  "hidden",
  "isArticle",
  "mutedInfo",
  "pinned",
  "sharingState",
  "status",
  "title",
  "url",
]);

function sidebar({
  currentWindow = null,
  contexts = [],
  containers = [],
  stored = {},
  replies = {},
  getBrowserInfo,
  channels = [],
  platform = "Linux",
} = {}) {
  const {document, stats} = fakeDocument();
  const messages = [];
  const listeners = [];
  const storageListeners = [];
  const runtimeListeners = [];
  const containerListeners = [];
  const resizeObservers = new Set();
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
    tabGroups: new Proxy({}, {get: () => ({addListener() {}})}),
    contextualIdentities: {
      query: async () => containers,
      onUpdated: {addListener: listener => containerListeners.push(listener)},
    },
    storage: {
      onChanged: {
        addListener(listener) {
          listeners.push({name: "onChanged"});
          storageListeners.push(listener);
        },
      },
      local: {get: async () => ({...stored})},
      session: sessionStorage(),
    },
    windows: {
      onRemoved: events.onRemoved,
      getCurrent: () => (currentWindow ? Promise.resolve(currentWindow) : new Promise(() => {})),
    },
    i18n: fakeI18n(),
    sidebarAction: {setTitle: async ({windowId, title}) => sidebarTitles.push({windowId, title})},
    runtime: {
      getBrowserInfo,
      onMessage: {addListener: listener => runtimeListeners.push(listener)},
      sendMessage: async message => {
        messages.push(message);
        const reply = {
          "context.list": () => contexts,
          "context.bind": () => ({saved: true}),
          ...replies,
        }[message.method];
        const result = reply ? reply(message.params) : [];
        return result?.__error ?? {ok: true, result};
      },
    },
  };
  const context = vm.createContext({
    document,
    browser,
    Node: Object,
    Intl,
    URL,
    setTimeout,
    clearTimeout,
    window: {addEventListener: (type, listener) => windowListeners.push({type, listener}), innerHeight: 600},
    performance: {now: () => stats.now},
    getComputedStyle: () => ({direction: "ltr"}),
    setInterval() {},
    requestAnimationFrame: callback => callback(),
    ResizeObserver: class {
      constructor(callback) {
        this.callback = callback;
      }
      observe() {
        resizeObservers.add(this);
      }
      disconnect() {
        resizeObservers.delete(this);
      }
    },
    BroadcastChannel: class {
      constructor() {
        channels.push(this);
      }
      // As in Firefox, the sender does not hear its own message.
      postMessage(data) {
        for (const channel of channels) if (channel !== this) channel.onmessage?.({data});
      }
    },
    navigator: {platform},
  });
  const html = readFileSync(join(__dirname, "../extension/sidebar.html"), "utf8");
  for (const file of [...html.matchAll(/<script src="([^"]+)"/g)].map(match => match[1])) {
    vm.runInContext(readFileSync(join(__dirname, "../extension", file), "utf8"), context, {filename: file});
  }
  const run = code => vm.runInContext(code, context);
  const tree = document.getElementById("tree");
  const main = tree.parentElement;
  const changeStorage = async (changes, area = "local") => {
    if (area === "local") for (const [key, {newValue}] of Object.entries(changes)) stored[key] = newValue;
    for (const listener of storageListeners) listener(changes, area);
    await new Promise(resolve => setImmediate(resolve));
  };
  const announce = message =>
    runtimeListeners.map(listener => listener(message, {id: "context-tree@pimlock.github.io"}));
  return {
    run,
    document,
    stats,
    messages,
    tree,
    main,
    listeners,
    sidebarTitles,
    windowListeners,
    changeStorage,
    announce,
    resizeObservers,
    containersChanged: async () => {
      for (const listener of containerListeners) listener();
      await settle();
    },
  };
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

test("a tab whose page failed to load is marked, also for screen readers, until it loads (#264)", () => {
  const {run, document, tree} = sidebar();
  const tabs = makeTabs(2);
  Object.assign(tabs[1], {title: "Weekly report", pageTitle: "Weekly report", pinned: true, failed: true});
  run(`renderTree(${JSON.stringify(tabs)})`);
  const row = () => treeItems(tree).find(item => item.dataset.tabId === tabs[1].id);
  const pinned = document.getElementById("pinned-shortcuts").firstChild;
  assert.equal(row().querySelector(".tab-title").textContent, "Weekly report");
  assert.equal(row().querySelector(".failed-mark").title, "Couldn’t load. Reload to try again.");
  assert.equal(row().getAttribute("aria-label"), "Pinned: Weekly report (couldn’t load)");
  assert.match(row().querySelector(".tab").title, /^Pinned: Weekly report \(couldn’t load\)/);
  assert.equal(pinned.querySelector(".failed-mark").getAttribute("aria-label"), "Couldn’t load");
  assert.equal(pinned.title, "Weekly report (couldn’t load)");

  tabs[1].discarded = true;
  run(`refreshTree(${JSON.stringify(tabs)})`);
  assert.equal(row().getAttribute("aria-label"), "Pinned: Weekly report (couldn’t load) (unloaded)");

  Object.assign(tabs[1], {failed: undefined, discarded: false});
  run(`refreshTree(${JSON.stringify(tabs)})`);
  assert.equal(row().querySelector(".failed-mark"), null);
  assert.equal(row().getAttribute("aria-label"), "Pinned: Weekly report");
  assert.equal(pinned.querySelector(".failed-mark"), null);
  assert.equal(pinned.title, "Weekly report");
});

test("the tabs of a split view are marked with their side, also for screen readers, until they are separated (#410)", () => {
  const {run, tree} = sidebar();
  const tabs = makeTabs(3);
  tabs.forEach((tab, index) => {
    Object.assign(tab, {title: ["Notes", "Draft", "Other"][index], parentId: null, tabId: index + 1});
  });
  Object.assign(tabs[0], {splitId: 7});
  Object.assign(tabs[1], {splitId: 7});
  run(`renderTree(${JSON.stringify(tabs)})`);
  const row = index => treeItems(tree).find(item => item.dataset.tabId === tabs[index].id);
  const mark = index => row(index).querySelector(".split-mark");
  assert.deepEqual([mark(0).dataset.side, mark(1).dataset.side, mark(2)], ["start", "end", null]);
  assert.equal(mark(0).title, "In split view with “Draft”");
  assert.match(row(1).getAttribute("aria-description"), /In split view with “Notes”/);
  assert.match(row(1).querySelector(".tab").title, /In split view with “Notes”/);

  tabs[1].title = "Final";
  run(`refreshTree(${JSON.stringify(tabs)})`);
  assert.equal(mark(0).title, "In split view with “Final”");

  for (const tab of tabs) delete tab.splitId;
  run(`refreshTree(${JSON.stringify(tabs)})`);
  assert.deepEqual([mark(0), mark(1)], [null, null]);
  assert.doesNotMatch(row(1).getAttribute("aria-description") ?? "", /split view/);
});

test("moving a row up with the keyboard goes past both tabs of a split view (#410)", async () => {
  const {run, messages} = sidebar();
  const tabs = makeTabs(3);
  tabs.forEach((tab, index) => {
    Object.assign(tab, {parentId: null, tabId: index + 1, ...(index < 2 && {splitId: 7})});
  });
  run(`renderTree(${JSON.stringify(tabs)})`);
  const placed = () => messages.filter(message => message.method === "tab.place").map(({params}) => params.targetId);
  run(`runTreeCommand({type: "place", index: 2, target: 1, position: "before"}, 2)`);
  await settle();
  run(`runTreeCommand({type: "place", index: 1, target: 0, position: "before"}, 1)`);
  await settle();
  assert.deepEqual(placed(), [tabs[0].id, tabs[0].id]);
});

test("pinned shortcuts include collapsed descendants and track the active tab", () => {
  const {run, document, tree} = sidebar();
  const tabs = makeTabs(5);
  tabs[0].folded = true;
  tabs[1].pinned = true;
  tabs[1].favIconUrl = "data:image/png;base64,AA==";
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
  tabs[1].favIconUrl = "data:image/png;base64,BB==";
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

test("the sidebar shows embedded site icons, and asks no site for one (#450)", () => {
  const {run, document, tree} = sidebar();
  const tabs = makeTabs(3);
  tabs[0].pinned = true;
  for (const address of ["http://example.com/a.ico", "https://example.com/a.ico", "HTTPS://example.com/a.ico"]) {
    for (const tab of tabs) tab.favIconUrl = address;
    run(`renderTree(${JSON.stringify(tabs)})`);
    for (const place of [tree, document.getElementById("pinned-shortcuts")]) {
      assert.equal(place.querySelectorAll("img").length, 0, address);
      assert.equal(place.querySelector(".site-initial").textContent, "E", "the letter stands in for it");
    }
  }
  tabs[1].favIconUrl = "data:image/png;base64,AA==";
  tabs[2].favIconUrl = "moz-extension://1/icon.svg";
  run(`renderTree(${JSON.stringify(tabs)})`);
  assert.deepEqual(
    tree.querySelectorAll("img").map(image => image.src),
    [tabs[1].favIconUrl, tabs[2].favIconUrl],
  );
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

test("right-clicking below the tabs opens a menu for the window (#284)", async () => {
  const {run, document, main, messages} = sidebar({containers: [{cookieStoreId: "c1", name: "Work", color: "blue"}]});
  await settle();
  run(`windowId = 7; renderTree(${JSON.stringify(makeTabs(2))}); updateSaveButtons(); showContextName()`);
  const menu = document.getElementById("tab-menu");
  const open = (event = {}) => {
    let prevented = false;
    main.oncontextmenu({
      target: main,
      preventDefault() {
        prevented = true;
      },
      ...event,
    });
    return prevented;
  };
  const labels = () => menu.children.filter(node => node.tagName === "BUTTON").map(node => node.textContent);
  const item = label => menu.children.find(node => node.textContent === label);

  assert.equal(open(), true, "Firefox's own menu stays closed");
  assert.equal(menu.hidden, false);
  assert.deepEqual(labels(), [
    "New tab",
    "New tab in container…",
    "Reopen closed tab",
    "Select tabs",
    "Name this window",
    "Park context",
  ]);
  await item("New tab").onclick();
  open();
  item("New tab in container…").onclick();
  await item("Work").onclick();
  open();
  await item("Reopen closed tab").onclick();
  open();
  await item("Select tabs").onclick();
  assert.equal(run("selectionMode"), true);
  open();
  assert.ok(item(run(`t("sidebarStopSelecting")`)));
  assert.deepEqual(
    messages
      .filter(({method}) => method === "tab.open" || method === "tab.closed.restore")
      .map(({method, params}) => [method, params.containerId ?? params.latest]),
    [
      ["tab.open", undefined],
      ["tab.open", "c1"],
      ["tab.closed.restore", true],
    ],
  );

  run('closeTabMenu(); savedContextId = "a"; savedContextName = "Trip"; showContextName()');
  open();
  assert.deepEqual(labels().slice(-4), ["Rename context", "Add context note", "Park context", "Archive context…"]);

  run("closeTabMenu()");
  assert.equal(open({defaultPrevented: true}), false, "a row's own menu is not replaced");
  assert.equal(menu.hidden, true);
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
  Object.assign(tabs[0], {note: "Main repo", active: false});
  tabs[1].active = true;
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
  assert.deepEqual(JSON.parse(data.get("application/x-context-tree-tab")), {
    tabId: "t5",
    pinned: false,
  });
  assert.equal(data.has("application/x-context-tree-pinned"), false);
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
    [30, 0, titleOf("t5").getBoundingClientRect().width],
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

test("dragging a pinned tab sets both tab and pinned MIME types; cross-window drops move tabs and append in empty space", async () => {
  const tabs = [
    {
      id: "p0",
      parentId: null,
      title: "Pinned",
      url: "https://example.com/p0",
      active: false,
      pinned: true,
      folded: false,
    },
    {
      id: "u0",
      parentId: null,
      title: "Unpinned 0",
      url: "https://example.com/u0",
      active: true,
      pinned: false,
      folded: false,
    },
    {
      id: "u1",
      parentId: null,
      title: "Unpinned 1",
      url: "https://example.com/u1",
      active: false,
      pinned: false,
      folded: false,
    },
  ];
  const page = sidebar({
    currentWindow: {id: 2, contextId: "work"},
    contexts: [{id: "work", name: "Work", windowId: 2, tabs: 3}],
    replies: {
      "tree.get": () => tabs,
      "tab.move": () => ({moved: 2, contextId: "work", windowId: 2}),
    },
  });
  await page.run("windowId = 2; render()");
  const rowOf = id => page.run(`rowCache.get("${id}").row`);

  // ondragstart on a pinned tab writes JSON payload + pinned marker MIME type
  const startData = new Map();
  const startDt = {setData: (type, value) => startData.set(type, value)};
  page.tree.ondragstart({target: rowOf("p0").querySelector(".tab"), clientX: 0, clientY: 0, dataTransfer: startDt});
  assert.deepEqual(JSON.parse(startData.get("application/x-context-tree-tab")), {
    windowId: 2,
    tabId: "p0",
    pinned: true,
  });
  assert.equal(startData.has("application/x-context-tree-pinned"), true);
  page.tree.ondragend();

  // Cross-window drag of an unpinned tab from window 9 over pinned row p0 (before) is rejected by pinned boundary
  const makeCrossDt = (payload, pinned = false) => ({
    types: pinned
      ? ["application/x-context-tree-tab", "application/x-context-tree-pinned"]
      : ["application/x-context-tree-tab"],
    getData: type => (type === "application/x-context-tree-tab" ? JSON.stringify(payload) : ""),
  });
  let prevented = false;
  page.tree.ondragover({
    target: rowOf("p0").querySelector(".tab"),
    clientY: 2,
    dataTransfer: makeCrossDt({windowId: 9, tabId: "src1", pinned: false}),
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, true, "the list can still scroll a place under it");
  assert.equal(rowOf("p0").hasAttribute("data-drop-target"), false);

  // Cross-window drag of a pinned tab from window 9 over pinned row p0 (before) is accepted
  const pinnedDt = makeCrossDt({windowId: 9, tabId: "srcP", pinned: true}, true);
  page.tree.ondragover({
    target: rowOf("p0").querySelector(".tab"),
    clientY: 2,
    dataTransfer: pinnedDt,
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.equal(rowOf("p0").dataset.dropTarget, "before");

  // Dropping sends tab.move with targetWindowId, targetId, position, clears drop target, and shows status
  page.messages.length = 0;
  page.tree.ondrop({
    target: rowOf("p0").querySelector(".tab"),
    clientY: 2,
    dataTransfer: pinnedDt,
    preventDefault() {},
  });
  await settle();
  assert.equal(rowOf("p0").hasAttribute("data-drop-target"), false);
  assert.deepEqual(
    JSON.parse(JSON.stringify(page.messages.filter(({method}) => method === "tab.move").map(({params}) => params))),
    [
      {
        windowId: 9,
        targetWindowId: 2,
        tabIds: ["srcP"],
        includeDescendants: true,
        targetId: "p0",
        position: "before",
      },
    ],
  );
  assert.match(page.document.getElementById("status").textContent, /Moved 2 tabs to “Work”/);

  // Empty-space drop in <main> rejects a pinned tab when unpinned tabs exist below the pinned section
  prevented = false;
  page.main.ondragover({
    target: page.main,
    clientY: 200,
    dataTransfer: pinnedDt,
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, true, "the list can still scroll a place under it");
  assert.equal(page.tree.hasAttribute("data-drop-target"), false);

  // Empty-space drop in <main> sets data-drop-target="append" on #tree and moves without targetId/position
  const appendDt = makeCrossDt({windowId: 9, tabId: "srcU", pinned: false});
  prevented = false;
  page.main.ondragover({
    target: page.main,
    clientY: 200,
    dataTransfer: appendDt,
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.equal(page.tree.dataset.dropTarget, "append");

  // Leaving <main> clears the append indicator
  page.main.ondragleave({relatedTarget: null});
  assert.equal(page.tree.hasAttribute("data-drop-target"), false);

  // Re-enter <main> and drop
  page.main.ondragover({
    target: page.main,
    clientY: 200,
    dataTransfer: appendDt,
    preventDefault() {},
  });
  assert.equal(page.tree.dataset.dropTarget, "append");

  page.messages.length = 0;
  page.main.ondrop({
    target: page.main,
    clientY: 200,
    dataTransfer: appendDt,
    preventDefault() {},
  });
  await settle();
  assert.equal(page.tree.hasAttribute("data-drop-target"), false);
  assert.deepEqual(
    JSON.parse(JSON.stringify(page.messages.filter(({method}) => method === "tab.move").map(({params}) => params))),
    [
      {
        windowId: 9,
        targetWindowId: 2,
        tabIds: ["srcU"],
        includeDescendants: true,
      },
    ],
  );

  // Unrelated drag type is ignored
  prevented = false;
  page.main.ondragover({
    target: page.main,
    clientY: 200,
    dataTransfer: {types: ["text/uri-list"], getData: () => "https://example.com"},
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, false);
  assert.equal(page.tree.hasAttribute("data-drop-target"), false);

  // Cross-window drop is disabled in selection mode
  page.run("toggleSelectionMode()");
  page.main.ondragover({
    target: page.main,
    clientY: 200,
    dataTransfer: appendDt,
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, false);
  assert.equal(page.tree.hasAttribute("data-drop-target"), false);

  // Unnamed window shows unnamed status and allows pinned empty-space drop when no unpinned tabs exist
  const unnamed = sidebar({
    currentWindow: {id: 3, contextId: null},
    contexts: [],
    replies: {
      "tree.get": () => [tabs[0]],
      "tab.move": () => ({moved: 1, contextId: null, windowId: 3}),
    },
  });
  await unnamed.run("windowId = 3; render()");
  prevented = false;
  unnamed.main.ondragover({
    target: unnamed.main,
    clientY: 200,
    dataTransfer: pinnedDt,
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.equal(unnamed.tree.dataset.dropTarget, "append");
  unnamed.main.ondrop({
    target: unnamed.main,
    clientY: 200,
    dataTransfer: pinnedDt,
    preventDefault() {},
  });
  await settle();
  assert.match(unnamed.document.getElementById("status").textContent, /Moved 1 tab to the context\./);

  // CSS styles include #tree[data-drop-target="append"] and forced-colors override
  const css = readFileSync(join(__dirname, "../extension/sidebar.css"), "utf8");
  assert.match(css, /#tree\[data-drop-target="append"\]::after/);
  const forced = css.slice(css.indexOf("@media (forced-colors: active)"));
  assert.match(forced, /#tree\[data-drop-target="append"\]::after/);
});

test("Always show notes shows every note under its row without icons or per-tab toggles, and follows changes", async () => {
  const page = sidebar({stored: {"sidebarAlwaysShowNotes.v1": true}});
  await settle();
  const tabs = makeTabs(3);
  tabs[0].note = "Read later";
  tabs[2].note = "Ask Ana\nabout the draft";
  page.run(`renderTree(${JSON.stringify(tabs)})`);
  const notes = () =>
    page.tree
      .querySelectorAll(".note-preview")
      .map(note => [note.querySelector(".note-text").textContent, note.hidden]);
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

const LINES = count => Array.from({length: count}, (_, line) => `Line ${line + 1}`).join("\n");

// Each note as "three more", "full less" or "full": how much of it shows, and its visible control.
function shownNotes(page) {
  return page.tree.querySelectorAll(".note-preview").map(note => {
    const button = note.querySelector(".note-more");
    const clamped = note.className.split(" ").includes("clamped");
    return [clamped ? "three" : "full", button && !button.hidden && button.textContent].filter(Boolean).join(" ");
  });
}

test("with Always show notes on, a long note shows three lines and a more control that expands it", async () => {
  const page = sidebar({stored: {"sidebarAlwaysShowNotes.v1": true}});
  await settle();
  const tabs = makeTabs(4);
  tabs[0].note = LINES(3);
  tabs[1].note = LINES(9);
  tabs[2].note = LINES(4);
  page.run(`windowId = 7; renderTree(${JSON.stringify(tabs)})`);
  assert.deepEqual(shownNotes(page), ["three", "three more", "three more"], "no control when nothing is hidden");
  const more = () => page.run('rowCache.get("t1").row').querySelector(".note-more");
  assert.equal(more().getAttribute("aria-hidden"), "true", "the row's menu is the way there for the keyboard");
  assert.equal(more().tabIndex, -1);
  assert.equal(more().title, "Show full note");
  assert.equal(treeItems(page.tree)[1].getAttribute("aria-describedby"), "note-t1");
  assert.equal(page.tree.querySelectorAll(".note-text")[1].textContent, LINES(9), "a screen reader gets all of it");

  page.messages.length = 0;
  page.tree.onclick({target: more()});
  assert.deepEqual(shownNotes(page), ["three", "full less", "three more"]);
  assert.equal(more().title, "Show less of note");
  page.tree.onclick({target: more()});
  assert.deepEqual(shownNotes(page), ["three", "three more", "three more"]);
  assert.deepEqual(page.messages, [], "the control does not switch to the tab");

  page.tree.onclick({target: page.tree.querySelectorAll(".note-text")[1]});
  await settle();
  assert.deepEqual([page.messages[0].method, page.messages[0].params.tabId], ["tab.focus", "t1"]);
});

test("a double click on the control of a long note only expands it, and blank lines at the end do not count", async () => {
  const page = sidebar({stored: {"sidebarAlwaysShowNotes.v1": true}});
  await settle();
  const tabs = makeTabs(6);
  tabs[0].note = LINES(9);
  tabs[1].note = `${LINES(3)}\n\n \n`;
  tabs[5].groupId = 5;
  const group = {id: 5, title: "Work", color: "blue", collapsed: false, note: LINES(5)};
  page.run(`windowId = 7; tabGroups = ${JSON.stringify([group])}; renderTree(${JSON.stringify(tabs)})`);
  assert.deepEqual(shownNotes(page), ["three more", "three", "three more"]);
  assert.equal(page.tree.querySelectorAll(".note-text")[1].textContent, LINES(3));

  const controls = () => page.tree.querySelectorAll(".note-more").filter(button => !button.hidden);
  const titles = page.tree.querySelectorAll(".tab");
  const listeners = page.document.listeners.filter(({type}) => type === "click");
  // The document's capture listeners see a click before the tree does.
  const click = event => {
    let stopped = false;
    const stopPropagation = () => {
      stopped = true;
    };
    for (const {listener} of listeners) listener({...event, preventDefault() {}, stopPropagation});
    if (!stopped) page.tree.onclick(event);
  };
  page.messages.length = 0;
  for (const [index, title] of [
    [0, titles[2]],
    [1, titles.at(-2)],
  ]) {
    click({target: controls()[index], detail: 1});
    click({target: title, detail: 2});
    click({target: title, detail: 3});
  }
  assert.deepEqual(shownNotes(page), ["full less", "three", "full less"]);
  const at = {detail: 1, clientX: 40, clientY: 90};
  click({...at, target: controls()[0], timeStamp: 1000});
  click({...at, target: titles[2], timeStamp: 1200});
  assert.deepEqual(shownNotes(page), ["three more", "three", "full less"]);
  assert.deepEqual(page.messages, [], "also when the browser counts each click as a first one");
  click({...at, target: titles[2], timeStamp: 1600});
  click({target: titles[2], detail: 2});
  await settle();
  const focused = page.messages.filter(({method}) => method === "tab.focus");
  assert.equal(focused.length, 2, "other double clicks work as before");
});

test("the row menus of tabs and groups expand and shorten a long note", async () => {
  const page = sidebar({stored: {"sidebarAlwaysShowNotes.v1": true}});
  await settle();
  const tabs = makeTabs(6);
  tabs[0].note = LINES(9);
  tabs[1].note = "Short";
  tabs[5].groupId = 5;
  const group = {id: 5, title: "Work", color: "blue", collapsed: false, note: LINES(5)};
  page.run(`windowId = 7; tabGroups = ${JSON.stringify([group])}; renderTree(${JSON.stringify(tabs)})`);
  const noteItems = labels => labels.filter(label => /^Show/.test(label));
  assert.deepEqual(noteItems(openMenu(page, "t0").labels), ["Show full note"]);
  assert.deepEqual(noteItems(openMenu(page, "t1").labels), [], "nothing to expand");
  openMenu(page, "t0").choose("Show full note");
  assert.deepEqual(noteItems(openMenu(page, "t0").labels), ["Show less of note"]);
  openMenu(page, "t0").choose("Show less of note");
  assert.deepEqual(shownNotes(page), ["three more", "three", "three more"]);

  const groupMenu = () => {
    page.run("openGroupMenu({preventDefault() {}}, tabGroups[0], rowCache.get(groupRowId(tabGroups[0])).row)");
    return page.document.getElementById("tab-menu").children;
  };
  const choose = label =>
    groupMenu()
      .find(item => item.textContent === label)
      .onclick();
  choose("Show full note");
  assert.deepEqual(shownNotes(page), ["three more", "three", "full less"]);
  choose("Show less of note");
  assert.deepEqual(shownNotes(page), ["three more", "three", "three more"]);
  const button = page.tree.querySelectorAll(".note-more").at(-1);
  page.messages.length = 0;
  page.tree.onclick({target: button});
  assert.deepEqual(shownNotes(page), ["three more", "three", "full less"]);
  assert.deepEqual(page.messages, [], "the group stays expanded");

  assert.equal(page.run('fullNote("t0")'), false);
  tabs[1].note = LINES(9);
  page.run(`renderTree(${JSON.stringify(tabs)})`);
  assert.equal(page.run('fullNote("t1")'), false);
  tabs[0].folded = true;
  page.run(`renderTree(${JSON.stringify(tabs)})`);
  assert.equal(page.run('fullNote("t1")'), undefined, "the palette has no command for a row in a folded branch");
});

test("a sidebar search shows a long note it matches in full, until it is shortened", async () => {
  const page = sidebar({stored: {"sidebarAlwaysShowNotes.v1": true}});
  await settle();
  const tabs = makeTabs(2);
  tabs[0].note = LINES(9);
  tabs[1].note = "Line";
  const filter = page.document.getElementById("filter");
  const search = query => {
    filter.value = query;
    filter.oninput();
    page.run(`renderTree(${JSON.stringify(tabs)})`);
  };
  search("line 8");
  assert.deepEqual(shownNotes(page), ["full less"]);
  page.tree.onclick({target: page.tree.querySelector(".note-more")});
  assert.deepEqual(shownNotes(page), ["three more"]);
  search("");
  assert.deepEqual(shownNotes(page), ["three more", "three"]);
  search("line");
  assert.deepEqual(shownNotes(page), ["full less", "full"], "a short note has no control when it matches either");
});

test("notes opened by hand show in full without a control, and the setting starts every note short", async () => {
  const page = sidebar();
  await settle();
  const tabs = makeTabs(2);
  tabs[0].note = LINES(9);
  page.run(`renderTree(${JSON.stringify(tabs)})`);
  openMenu(page, "t0").choose("Show note");
  assert.deepEqual(shownNotes(page), ["full"]);
  assert.equal(page.tree.querySelector(".note-more"), null);
  assert.equal(page.resizeObservers.size, 0, "nothing to measure");
  await page.changeStorage({"sidebarAlwaysShowNotes.v1": {newValue: true}});
  assert.deepEqual(shownNotes(page), ["three more"]);

  // A narrower sidebar wraps the note into more lines.
  assert.equal(page.resizeObservers.size, 1);
  const button = page.tree.querySelector(".note-more");
  button.hidden = true;
  for (const observer of page.resizeObservers) observer.callback();
  assert.equal(button.hidden, false);
  await page.changeStorage({"sidebarAlwaysShowNotes.v1": {newValue: false}});
  assert.equal(page.resizeObservers.size, 0);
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
    "New child tab",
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
    "Add to new group…",
    SEPARATOR,
    "Move tab to…",
    "Move branch to…",
    "Copy URL",
    "Copy as Markdown",
    "Select tab",
    SEPARATOR,
    "Close tab",
    "Close branch",
    "Reopen closed tab",
  ]);
  page.run('selection.add("t1"); selection.add("t2"); renderTree(lastTree)');
  assert.deepEqual(openMenu(page, "t1").labels, [
    "New tab below",
    "New child tab",
    SEPARATOR,
    "Reload selected tabs",
    "Mute selected tabs",
    "Pin tab",
    "Unload selected tabs",
    "Duplicate selected tabs",
    SEPARATOR,
    "Add note…",
    SEPARATOR,
    "Add to new group…",
    SEPARATOR,
    "Move selected tabs to…",
    "Copy URLs",
    "Copy as Markdown",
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
  assert.deepEqual(await sent("t1", "New child tab"), ["tab.open", {windowId, url: "about:newtab", parentId: "t1"}]);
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
  const child = await selected("t2", "New child tab");
  assert.deepEqual(child, ["tab.open", {windowId, url: "about:newtab", parentId: "t2"}]);
});

test("a sidebar message clears when the tab it describes changes elsewhere, and a notice stays", async () => {
  let tabs = makeTabs(3);
  const page = sidebar({
    replies: {
      "tree.get": () => tabs,
      "tab.mute": ({tabIds, muted}) => {
        tabs = tabs.map(tab => (tabIds.includes(tab.id) ? {...tab, muted} : tab));
        return {changed: tabIds.length};
      },
    },
  });
  page.run("windowId = 7");
  await page.run("render()");
  const status = page.document.getElementById("status");
  await openMenu(page, "t1").choose("Mute tab");
  assert.equal(status.textContent, "Muted 1 tab.");

  tabs = tabs.map(tab => ({...tab, title: `${tab.title} loaded`, active: tab.id === "t2"}));
  await page.run("render()");
  assert.equal(status.textContent, "Muted 1 tab.", "page loads and switching tabs keep it");

  tabs = tabs.map(tab => (tab.id === "t1" ? {...tab, muted: false} : tab));
  await page.run("render()");
  assert.equal(status.textContent, "", "unmuted from the palette");

  page.run('runTreeCommand({type: "place", target: 99, position: "before"}, 0)');
  assert.equal(status.textContent, "Pinned and unpinned tabs stay in separate groups.");
  tabs = tabs.map(tab => (tab.id === "t0" ? {...tab, pinned: true} : tab));
  await page.run("render()");
  assert.equal(status.textContent, "", "a refused move only explains itself, so it clears like a done message");

  page.run('showStatus("Could not reach the tab.", "notice")');
  tabs = tabs.slice(1);
  await page.run("render()");
  assert.equal(status.textContent, "Could not reach the tab.");
});

test("typing a name or note elsewhere does not redraw the list (#460)", async () => {
  let reads = 0;
  const page = sidebar({replies: {"tree.get": () => makeTabs(++reads && 2)}});
  page.run("windowId = 7");
  const wait = () => new Promise(resolve => setTimeout(resolve, 150));
  await page.changeStorage({"draft:note:tab:a": {newValue: {text: "x", saved: "", at: 1}}}, "session");
  await wait();
  assert.equal(reads, 0);
  await page.changeStorage({other: {newValue: 1}});
  await wait();
  assert.equal(reads, 1);
});

test("a failed refresh says so until a later refresh works", async () => {
  let failing = true;
  const page = sidebar({
    replies: {
      "tree.get": () => {
        if (failing) throw new Error("The background is restarting");
        return makeTabs(2);
      },
    },
  });
  page.run("windowId = 7");
  const status = page.document.getElementById("status");
  const refresh = async () => {
    page.run("scheduleRender()");
    await new Promise(resolve => setTimeout(resolve, 150));
  };
  await refresh();
  assert.equal(status.textContent, "The background is restarting");
  await refresh();
  assert.equal(status.textContent, "The background is restarting", "it is a notice, not a timed message");
  failing = false;
  await refresh();
  assert.equal(status.textContent, "");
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

test("the sidebar's search finds Polish names, pages, notes and groups with and without Polish letters (#258)", () => {
  const page = sidebar();
  const tabs = namedTabs();
  tabs[0].title = "Zażółć gęślą";
  tabs[1].title = "Łódź".normalize("NFD");
  tabs[1].parentId = null;
  tabs[1].note = "Zadzwonić później";
  const filter = page.document.getElementById("filter");
  const search = query => {
    filter.value = query;
    page.run(`renderTree(${JSON.stringify(tabs)})`);
    return treeItems(page.tree).map(item => item.dataset.tabId);
  };
  for (const [query, expected] of [
    ["gesla", ["t0"]],
    ["GĘŚLĄ", ["t0"]],
    ["lodz", ["t1"]],
    ["łódź", ["t1"]],
    ["pozniej", ["t1"]],
    ["zolc", ["t0"]],
    ["lodzz", []],
  ])
    assert.deepEqual(search(query), expected, query);
  assert.equal(page.run("renderedFilter"), "lodzz");

  tabs[0].groupId = 5;
  const group = {id: 5, title: "Księgowość", color: "blue", collapsed: false, note: "Faktury z łąki"};
  page.run(`tabGroups = ${JSON.stringify([group])}`);
  for (const query of ["ksiegowosc", "księgowość", "laki"]) {
    filter.value = query;
    page.run(`renderTree(${JSON.stringify(tabs)})`);
    const found = treeItems(page.tree).map(item => item.dataset.tabId ?? "group");
    assert.deepEqual(found, ["group", "t0"], query);
  }
});

test("a named tab without a known page title shows no page title in its tooltip, description, search or dialog", async () => {
  const page = sidebar();
  const tabs = namedTabs();
  tabs[1].pageTitle = null;
  page.run(`windowId = 7; renderTree(${JSON.stringify(tabs)})`);
  const named = treeItems(page.tree)[1];
  assert.match(named.querySelector(".tab").title, /^Budget · (?!Page title)/);
  assert.doesNotMatch(named.getAttribute("aria-description") ?? "", /Page title/);

  const filter = page.document.getElementById("filter");
  filter.value = "null";
  page.run("renderTree(lastTree)");
  assert.equal(treeItems(page.tree).length, 0, "the missing page title is not searched as text");
  filter.value = "";
  page.run("renderTree(lastTree)");

  const dialog = page.document.getElementById("tab-name-dialog");
  dialog.showModal = () => {};
  const line = page.document.getElementById("tab-name-page");
  await openMenu(page, "t1").choose("Rename tab…");
  assert.deepEqual([line.hidden, line.textContent], [true, ""]);
  page.run(`renderTree(${JSON.stringify(tabs)})`);
  await openMenu(page, "t0").choose("Rename tab…");
  assert.equal(line.hidden, false);
  assert.match(line.textContent, /^Page title: /);
});

test("Rename tab… opens a dialog with the name, saves a new one, and Use page title removes it", async () => {
  // Like the background, a name equal to the page title is no name.
  const titles = new Map(namedTabs().map(tab => [tab.id, tab.pageTitle]));
  const page = sidebar({
    replies: {"tab.name.set": ({tabId, name}) => ({name: name.trim() === titles.get(tabId) ? "" : name.trim()})},
  });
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
  assert.equal(get("status").textContent, "Tab renamed to “Quarterly budget”.");
  assert.equal(get("status").querySelector(".status-name").textContent, "Quarterly budget");

  await menu("t1").choose("Rename tab…");
  await get("tab-name-form").onsubmit({preventDefault() {}});
  assert.equal(dialog.open, false);
  assert.equal(get("status").textContent, "", "a named tab saved unchanged reports nothing");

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

// The sidebar with the rename dialog's open state simulated; `rename` opens it from the tab's menu.
function renameDialog(tabs, reply = ({name}) => ({name: name.trim()})) {
  const page = sidebar({replies: {"tab.name.set": reply}});
  const get = id => page.document.getElementById(id);
  const dialog = get("tab-name-dialog");
  dialog.showModal = () => {
    dialog.open = true;
  };
  dialog.close = () => {
    dialog.open = false;
  };
  return {
    get,
    dialog,
    rename: id => {
      page.run(`windowId = 7; renderTree(${JSON.stringify(tabs)})`);
      return openMenu(page, id).choose("Rename tab…");
    },
    submit: () => get("tab-name-form").onsubmit({preventDefault() {}}),
    sent: () => page.messages.filter(({method}) => method === "tab.name.set").map(({params}) => params.name),
  };
}

test("Use page title says the tab shows its URL when its page title is unknown", async () => {
  const tabs = namedTabs();
  for (const pageTitle of [null, tabs[1].url]) {
    tabs[1].pageTitle = pageTitle;
    const h = renameDialog(tabs);
    await h.rename("t1");
    await h.get("clear-tab-name").onclick();
    assert.equal(h.get("status").textContent, "The tab now shows its URL.");
  }
});

test("Use page title says the tab shows its URL when Firefox made the page's title from its URL", async () => {
  const cases = [
    ["https://www.example.com/some/report?x=1", "example.com/some/report?x=1", true],
    ["http://example.com/", "example.com/", true],
    ["http://xn--w-uga1v8h.example/x", "żółw.example/x", true],
    ["http://example.com/hash#a%20b", "example.com/hash#a b", true],
    ["http://example.com/%3Cq%3E", "example.com/<q>", true],
    [`https://www.example.com/${"long/".repeat(60)}`, `example.com/${"long/".repeat(60)}`.slice(0, 256), true],
    [`https://example.com/?q=${"a%20b".repeat(120)}`, `example.com/?q=${"a b".repeat(120)}`.slice(0, 256), true],
    [`https://example.com/${"long/".repeat(60)}`, `example.com/${"long/".repeat(60)}`.slice(0, 255), false],
    [`https://example.com/${"long/".repeat(60)}`, `example.com/${"other/".repeat(60)}`.slice(0, 256), false],
    ["https://example.com/", "example.com", false],
    ["https://example.com/", "Example.com/", false],
    ["https://www.example.com/a", "www.example.com/a", false],
    ["https://example.com/pricing", "example.com/docs", false],
    ["https://example.com/a", "a/b testing", false],
    ["about:config", "Advanced/Preferences", false],
  ];
  for (const [url, pageTitle, showsUrl] of cases) {
    const tabs = namedTabs();
    Object.assign(tabs[1], {url, pageTitle});
    const h = renameDialog(tabs);
    await h.rename("t1");
    await h.get("clear-tab-name").onclick();
    assert.equal(
      h.get("status").textContent,
      showsUrl ? "The tab now shows its URL." : "The tab shows its page title again.",
      `${pageTitle} at ${url}`,
    );
  }
});

test("a name that is also the page title is shown once in the row's tooltip and description", () => {
  const page = sidebar();
  const tabs = namedTabs();
  tabs[1].pageTitle = tabs[1].label;
  page.run(`windowId = 7; renderTree(${JSON.stringify(tabs)})`);
  const row = treeItems(page.tree)[1];
  assert.doesNotMatch(row.querySelector(".tab").title, /Page title/);
  assert.doesNotMatch(row.getAttribute("aria-description") ?? "", /Page title/);
});

test("a group page that gets its page's own name back reports the rename", async () => {
  const tabs = namedTabs().map(tab => ({...tab, group: true}));
  const h = renameDialog(tabs);
  await h.rename("t1");
  h.get("tab-name").value = "Q3 spreadsheet - Sheets";
  await h.submit();
  assert.deepEqual(h.sent(), ["Q3 spreadsheet - Sheets"]);
  assert.equal(h.get("status").textContent, "Tab renamed to “Q3 spreadsheet - Sheets”.");
});

test("saving a page title over 200 characters unchanged closes the dialog without naming the tab", async () => {
  const tabs = namedTabs();
  tabs[0].title = tabs[0].pageTitle = "Long title ".repeat(30);
  const h = renameDialog(tabs);
  await h.rename("t0");
  await h.submit();
  assert.equal(h.dialog.open, false);
  assert.deepEqual(h.sent(), []);
  assert.equal(h.get("status").textContent, "");
});

test("the rename dialog offers no page title for a group page, and saves an older name to the page", async () => {
  const tabs = namedTabs().map(tab => ({...tab, group: tab.id !== "t2"}));
  tabs[0].label = tabs[0].title;
  const h = renameDialog(tabs);
  await h.rename("t0");
  for (const id of ["clear-tab-name", "tab-name-page", "tab-name-hint"]) assert.equal(h.get(id).hidden, true, id);
  assert.equal(h.get("tab-name-hint").textContent, "", "the hint is not read out either");
  await h.submit();
  assert.deepEqual(h.sent(), [], "the page already has this name");

  await h.rename("t1");
  await h.submit();
  assert.deepEqual(h.sent(), ["Budget"], "renamed before the page followed its name");
  assert.equal(h.get("status").textContent, "Tab renamed to “Budget”.");

  await h.rename("t2");
  assert.equal(h.get("tab-name-hint").hidden, false);
  assert.equal(h.get("tab-name-hint").textContent, "Leave empty to show the page title.");
});

test("a long name in the status message ends in an ellipsis on one line, and gets a line of its own when narrow", async () => {
  const page = sidebar({replies: {"tab.name.set": ({name}) => ({name})}});
  page.run(`windowId = 7; renderTree(${JSON.stringify(namedTabs())})`);
  const get = id => page.document.getElementById(id);
  const dialog = get("tab-name-dialog");
  dialog.showModal = () => {};
  dialog.close = () => {};
  const name = "Quarterly planning ".repeat(10).trim();
  const status = get("status");
  status.clientWidth = 300;
  await openMenu(page, "t0").choose("Rename tab…");
  get("tab-name").value = name;
  await get("tab-name-form").onsubmit({preventDefault() {}});
  const parts = node => node.childNodes.map(part => (part.childNodes.length ? parts(part) : part.textContent));
  assert.deepEqual(parts(status), ["Tab renamed to ", ["“", name, "”."]]);
  assert.equal(status.textContent, `Tab renamed to “${name}”.`);
  const named = status.querySelector(".status-name");
  assert.equal(named.title, name, "the whole name shows on hover");
  // Text is 7 px a character wide and the minimum for the name is 5 em of 13 px.
  assert.equal(named.style.maxWidth, "174px", "what the other text leaves on the line");
  assert.doesNotMatch(status.className, /status-wraps/);

  status.clientWidth = 150;
  for (const {type, listener} of page.windowListeners) if (type === "resize") listener();
  assert.match(status.className, /status-wraps/, "too narrow for 65 px of name next to the text");
  assert.equal(named.style.maxWidth, "129px", "the line minus the quotes and full stop");
});

test("a tab metadata write from anywhere refreshes the sidebar when the tab is in its tree", async () => {
  const page = sidebar();
  const tabs = makeTabs(2).map((tab, index) => ({...tab, tabId: 100 + index}));
  page.run(`windowId = 7; renderTree(${JSON.stringify(tabs)})`);
  const treeReads = () => page.messages.filter(({method}) => method === "tree.get").length;
  const wait = () => new Promise(resolve => setTimeout(resolve, 120));

  assert.deepEqual(page.announce({tabNodeChanged: 999}), [undefined], "never answers the background");
  await wait();
  assert.equal(treeReads(), 0, "a tab of another window changes nothing here");

  page.announce({tabNodeChanged: 101});
  await wait();
  assert.equal(treeReads(), 1);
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
  assert.deepEqual(sidebarTitles, [
    {windowId: 7, title: "Work"},
    {windowId: 7, title: "Renamed"},
    {windowId: 7, title: null},
  ]);
});

test("on Firefox 161+ a named context shows its name only in Firefox's header, with rename and park by the search", async () => {
  const current = {id: "work", windowId: 7, name: ""};
  const {run, document} = sidebar({contexts: [current]});
  const get = id => document.getElementById(id);
  const [view, toolbar, rename, note, park] = ["context-view", "toolbar", "rename", "context-note", "park"].map(get);
  view.append(get("context-name"), rename, note, park);
  toolbar.append(get("select-mode"), get("open-commands"));
  const ids = node => node.childNodes.map(child => child.id);
  run("windowId = 7; firefoxShowsName = true");

  await run("render()");
  assert.deepEqual(ids(view), ["context-name", "rename", "context-note", "park"], "an unnamed window keeps its row");
  assert.equal(get("sidebar-header").className, "");

  rename.focus();
  current.name = "Work";
  await run("render()");
  assert.deepEqual(ids(view), ["context-name"]);
  assert.deepEqual(ids(toolbar), ["rename", "context-note", "park", "select-mode", "open-commands"]);
  assert.equal(get("sidebar-header").className, "name-in-firefox");
  assert.equal(document.activeElement, rename, "the pencil keeps focus as it moves");
  assert.equal(rename.className + note.className + park.className, "", "bordered like the other toolbar buttons");
  await run("render()");
  assert.deepEqual(
    ids(toolbar),
    ["rename", "context-note", "park", "select-mode", "open-commands"],
    "a later render leaves it",
  );

  run("setRenaming(true)");
  assert.equal(get("name-form").hidden, false);
  assert.equal(
    rename.hidden && note.hidden && park.hidden,
    true,
    "rename, note, and park step aside while the field is open",
  );
  run("setRenaming(false)");
  assert.equal(rename.hidden || note.hidden || park.hidden, false);

  run("firefoxShowsName = false; layoutHeader()");
  assert.deepEqual(ids(view), ["context-name", "rename", "context-note", "park"], "before 161 the header is unchanged");
  assert.deepEqual(ids(toolbar), ["select-mode", "open-commands"]);
  assert.equal(get("sidebar-header").className, "");
  assert.deepEqual(
    [rename.className, note.className, park.className],
    ["quiet", "quiet", "quiet"],
    "borderless again in the name row",
  );
});

test("the sidebar context note button opens the note dialog for a named context and reflects existing notes", async () => {
  const contexts = [];
  const savedNotes = [];
  const page = sidebar({
    contexts,
    replies: {
      "context.note.set": params => {
        savedNotes.push(structuredClone(params));
        contexts[0].note = params.note;
        return {note: params.note};
      },
    },
  });
  const get = id => page.document.getElementById(id);
  const dialog = get("note-dialog");
  dialog.showModal = () => {
    dialog.open = true;
  };
  dialog.close = () => {
    dialog.open = false;
  };
  page.run("windowId = 7");

  await page.run("render()");
  assert.equal(get("context-note").disabled, true, "disabled on an unnamed window");
  assert.equal(get("context-note").className.includes("has-note"), false);

  contexts.push({id: "work", windowId: 7, name: "Work", note: ""});
  await page.run("render()");
  assert.equal(get("context-note").disabled, false, "enabled on a named context");
  assert.equal(get("context-note").className.includes("has-note"), false);
  assert.equal(get("context-note").title, "Add context note");

  get("context-note").onclick();
  assert.equal(dialog.open, true);
  assert.equal(get("note-title").textContent, "Context note");
  assert.equal(get("tab-note").value, "");

  get("tab-note").value = "Focus on auth PRs";
  await page.run("saveNote()");
  assert.equal(dialog.open, false);
  assert.deepEqual(savedNotes, [{windowId: 7, contextId: "work", note: "Focus on auth PRs"}]);
  assert.equal(get("status").textContent, "Context note saved.");

  await page.run("render()");
  assert.equal(get("context-note").className.includes("has-note"), true);
  assert.equal(get("context-note").getAttribute("aria-label"), "Show context note");
  assert.equal(get("context-note").title, "Show context note\nFocus on auth PRs");
  get("edit-context-note").onclick();
  assert.equal(dialog.open, true, "the pencil beside the note edits it");
  assert.equal(get("tab-note").value, "Focus on auth PRs");

  // Editing a tab note still sets the Tab note heading.
  page.run('editNote({id: "t1", note: "tab detail"})');
  assert.equal(get("note-title").textContent, "Tab note");
  assert.equal(get("tab-note").value, "tab detail");
});

// Lays out a sidebar whose runtime reports the given version, after its startup version check.
async function headerSidebar(getBrowserInfo) {
  const page = sidebar({contexts: [{id: "work", windowId: 7, name: "Work"}], getBrowserInfo});
  const get = id => page.document.getElementById(id);
  const flush = () => new Promise(resolve => setImmediate(resolve));
  await flush();
  get("context-view").append(get("context-name"), get("rename"), get("park"));
  get("toolbar").append(get("select-mode"));
  page.run("windowId = 7");
  const inRow = () => get("rename").parentElement === get("context-view");
  return {...page, flush, inRow};
}

test("the startup version check puts a named context's buttons in the toolbar on Firefox 161+", async () => {
  const {run, inRow} = await headerSidebar(async () => ({version: "161.0"}));
  await run("render()");
  assert.equal(inRow(), false);
});

test("before Firefox 161 the startup version check leaves a named context's row alone", async () => {
  const {run, inRow} = await headerSidebar(async () => ({version: "160.0"}));
  await run("render()");
  assert.equal(inRow(), true);
});

test("if Firefox refuses the sidebar title, the name shows in our own header again", async () => {
  const {run, flush, inRow, document} = await headerSidebar(async () => ({version: "161.0"}));
  run(`browser.sidebarAction.setTitle = () => Promise.reject(new Error("refused"));
    console.error = () => {}`);
  await run("render()");
  await flush();
  assert.equal(inRow(), true);
  assert.equal(document.getElementById("sidebar-header").className, "");
});

test("a version check that arrives after Firefox refused the title keeps our own header", async () => {
  let report;
  const {run, flush, inRow} = await headerSidebar(() => new Promise(resolve => (report = resolve)));
  run(`browser.sidebarAction.setTitle = () => Promise.reject(new Error("refused"));
    console.error = () => {}`);
  await run("render()");
  await flush();
  report({version: "161.0"});
  await flush();
  assert.equal(inRow(), true);
});

// The palette's dialog markup and wording: the sidebar answers it the way <form method="dialog"> does.
function parkDialog(page) {
  const dialog = page.document.getElementById("park-dialog");
  dialog.showModal = () => {
    dialog.open = true;
  };
  return {
    dialog,
    answer: async value => {
      dialog.open = false;
      dialog.returnValue = value;
      await dialog.onclose();
      await settle();
    },
  };
}
const parked = page =>
  page.messages.filter(message => message.method === "context.park").map(message => structuredClone(message.params));

for (const [stored, asked] of [
  [{}, true],
  [{"askBeforeParking.v1": false}, false],
]) {
  test(`the Park button ${asked ? "asks first in the extension's dialog by default" : "parks at once when Ask before parking is off"} (#74, #112)`, async () => {
    const page = sidebar({
      contexts: [{id: "work", windowId: 7, name: "Work"}],
      stored,
      replies: {"context.park": () => ({saved: true})},
    });
    const {dialog, answer} = parkDialog(page);
    page.run("windowId = 7");
    await page.run("render()");
    const parking = page.run("saveContext(true)");
    await settle();
    assert.equal(dialog.open === true, asked);
    if (asked) {
      assert.equal(page.document.getElementById("park-title").textContent, "Park “Work”?");
      assert.deepEqual(parked(page), [], "nothing parks before the answer");
      await answer("cancel");
      await parking;
      assert.deepEqual(parked(page), [], "cancelling parks nothing");
      assert.equal(page.document.activeElement, page.document.getElementById("park"));
      const again = page.run("saveContext(true)");
      await settle();
      await answer("park");
      await again;
    } else {
      await parking;
    }
    assert.deepEqual(parked(page), [{windowId: 7, name: "Work"}]);
    assert.equal(page.document.getElementById("status").textContent, "Parked “Work”.");
  });
}

const lostTabs = count => Array.from({length: count}, (_, i) => ({id: `x${i + 1}`, title: `Later ${i + 1}`}));
for (const asks of [true, false]) {
  test(`parking an older window names the saved tabs that would go, with Ask before parking ${asks ? "on" : "off"} (#423)`, async () => {
    const page = sidebar({
      contexts: [{id: "work", windowId: 7, name: "Work", drops: lostTabs(7)}],
      stored: {"askBeforeParking.v1": asks},
      replies: {"context.park": () => ({saved: true})},
    });
    const {dialog, answer} = parkDialog(page);
    const get = id => page.document.getElementById(id);
    page.run("windowId = 7");
    await page.run("render()");
    const parking = page.run("saveContext(true)");
    await settle();
    assert.equal(dialog.open, true);
    assert.equal(get("park-title").textContent, "Park “Work”?");
    assert.equal(get("park-loss").hidden, false);
    assert.match(get("park-loss").textContent, /^7 saved tabs aren't open in this window\./);
    assert.match(get("park-loss").textContent, /Later 1Later 2Later 3Later 4Later 5\+ 2 moreOpen these tabs$/);
    assert.equal(get("park-description").hidden, !asks, "what parking does is only for those who want to be asked");
    // The sidebar can be drawn again meanwhile, which disables its buttons.
    await page.run("render()");
    assert.equal(get("park").disabled, true);
    await answer("cancel");
    await parking;
    assert.deepEqual(parked(page), []);
    assert.equal(get("park").disabled, false, "it can be used again");
    assert.equal(page.document.activeElement, get("park"));
    const again = page.run("saveContext(true)");
    await settle();
    await answer("park");
    await again;
    assert.deepEqual(parked(page), [{windowId: 7, name: "Work", drops: lostTabs(7).map(tab => tab.id)}]);
  });
}

test("the park question about one tab, and about an older window", async () => {
  for (const [older, expected] of [
    [false, /you cannot undo this\.Later 1Open this tab$/],
    [true, /you cannot undo this\. Pages opened later in its other tabs are replaced too\.Later 1Open this tab$/],
  ]) {
    const page = sidebar({contexts: [{id: "work", windowId: 7, name: "Work", older, drops: lostTabs(1)}]});
    const {answer} = parkDialog(page);
    page.run("windowId = 7");
    await page.run("render()");
    const parking = page.run("saveContext(true)");
    await settle();
    assert.match(page.document.getElementById("park-loss").textContent, expected);
    await answer("cancel");
    await parking;
  }
});

test("the Park button asks again when the background finds saved tabs to lose that the sidebar did not know (#423)", async () => {
  const contexts = [{id: "work", windowId: 7, name: "Work", drops: []}];
  const page = sidebar({
    contexts,
    stored: {"askBeforeParking.v1": false},
    replies: {
      "context.park": ({drops = []}) => {
        contexts[0].drops = lostTabs(1);
        if (!drops.length) throw Object.assign(new Error("1"), {code: "savedTabsNotOpen", params: ["1"]});
        return {saved: true};
      },
    },
  });
  const {dialog, answer} = parkDialog(page);
  page.run("windowId = 7");
  await page.run("render()");
  const parking = page.run("saveContext(true)");
  await settle();
  await settle();
  assert.equal(dialog.open, true);
  assert.match(page.document.getElementById("park-loss").textContent, /^1 saved tab isn't open in this window\./);
  await answer("park");
  await parking;
  assert.deepEqual(parked(page).at(-1), {windowId: 7, name: "Work", drops: ["x1"]});
  assert.equal(page.document.getElementById("status").textContent, "Parked “Work”.");
});

test("archiving an older window names the saved tabs that would go (#423)", async () => {
  const page = sidebar({
    contexts: [{id: "work", windowId: 7, name: "Work", note: "Plan", drops: lostTabs(2)}],
    replies: {"context.archive": () => ({id: "work"})},
  });
  const get = id => page.document.getElementById(id);
  const dialog = get("archive-dialog");
  dialog.showModal = () => {
    dialog.open = true;
  };
  dialog.close = () => {
    dialog.open = false;
  };
  page.run("windowId = 7");
  await page.run("render()");
  page.run("showArchiveDialog()");
  assert.match(
    get("archive-loss").textContent,
    /^2 saved tabs aren't open in this window\..*Later 1Later 2Open these tabs$/,
  );
  assert.equal(get("archive-note").value, "Plan");
  await page.run("archiveThisContext()");
  const sent = page.messages.filter(({method}) => method === "context.archive").map(({params}) => ({...params}));
  assert.deepEqual(structuredClone(sent), [{windowId: 7, contextId: "work", note: "Plan", drops: ["x1", "x2"]}]);
});

test("renaming a context with the pencil changes only its name", async () => {
  const page = sidebar({
    contexts: [{id: "work", windowId: 7, name: "Work", drops: lostTabs(1)}],
    replies: {"context.rename": ({name}) => ({id: "work", name})},
  });
  const get = id => page.document.getElementById(id);
  page.run("windowId = 7");
  await page.run("render()");
  get("rename").onclick();
  get("name").value = "Trip";
  get("name").oninput();
  await page.run("saveContext(false)");
  const sent = page.messages.filter(({method}) => /^context\.(bind|rename|save)$/.test(method));
  assert.deepEqual(structuredClone(sent.map(({method, params}) => [method, params])), [
    ["context.rename", {windowId: 7, contextId: "work", name: "Trip"}],
  ]);
  assert.equal(get("status").textContent, "Saved “Trip”.");
  assert.equal(get("name-form").hidden, true);
});

test("the park question can open the saved tabs instead (#457)", async () => {
  const page = sidebar({
    contexts: [{id: "work", windowId: 7, name: "Work", drops: lostTabs(2)}],
    replies: {"context.open-missing": () => ({opened: 2})},
  });
  const {dialog} = parkDialog(page);
  dialog.close = value => {
    dialog.open = false;
    dialog.returnValue = value;
    dialog.onclose();
  };
  page.run("windowId = 7");
  await page.run("render()");
  const parking = page.run("saveContext(true)");
  await settle();
  const button = page.document.getElementById("park-loss").querySelector("button");
  assert.equal(button.textContent, "Open these tabs");
  await button.onclick();
  await parking;
  await settle();
  assert.deepEqual(parked(page), []);
  const sent = page.messages.filter(({method}) => method === "context.open-missing");
  assert.deepEqual(structuredClone(sent.map(({params}) => params)), [{windowId: 7}]);
  assert.equal(page.document.getElementById("status").textContent, "Opened 2 saved tabs.");
});

test("in an unnamed window the Park button asks for a name, then confirms and parks under it (#112)", async () => {
  const page = sidebar({contexts: [], replies: {"context.park": () => ({saved: true})}});
  const {dialog, answer} = parkDialog(page);
  const get = id => page.document.getElementById(id);
  page.run("windowId = 7");
  await page.run("render()");
  assert.equal(get("park").disabled, false, "the button is available without a name");
  get("park").onclick();
  await settle();
  assert.equal(get("name-form").hidden, false);
  assert.equal(page.document.activeElement, get("name"));
  assert.equal(get("save").getAttribute("aria-label"), "Park context");
  assert.equal(get("save").title, "Park context (Enter)");
  assert.equal(
    get("status").textContent,
    "Name this window to park it. You can reopen it from Contexts under this name.",
  );
  assert.equal(get("save").disabled, true, "an empty name cannot park");

  get("name").value = "Errands";
  get("name").oninput();
  const submit = () => get("name-form").onsubmit({preventDefault() {}});
  submit();
  await settle();
  assert.equal(dialog.open, true);
  assert.equal(get("park-title").textContent, "Park “Errands”?");
  await answer("cancel");
  assert.deepEqual(parked(page), []);
  assert.equal(get("name-form").hidden, false, "cancelling returns to the name");
  assert.equal(page.document.activeElement, get("name"));

  submit();
  await settle();
  await answer("park");
  assert.deepEqual(parked(page), [{windowId: 7, name: "Errands"}]);

  get("park").onclick();
  get("cancel-rename").onclick();
  assert.equal(get("save").getAttribute("aria-label"), "Save name", "renaming later saves again");
  assert.equal(get("save").title, "Save name (Enter)");
});

test("the park name step checks the name before asking, and Esc returns to the Park button (#112)", async () => {
  const page = sidebar({
    contexts: [{id: "taken", windowId: null, name: "Taken"}],
    replies: {"context.park": () => ({saved: true})},
  });
  const {dialog} = parkDialog(page);
  const get = id => page.document.getElementById(id);
  get("name-form").append(get("name"), get("save"), get("cancel-rename"));
  page.document.body.append(get("name-form"), get("park"));
  page.run("windowId = 7");
  await page.run("render()");
  get("park").focus();
  get("park").onclick();
  await settle();
  assert.equal(get("name-form").children.at(-1), get("save"), "Park context sits where the Park button was");

  get("name").value = "taken";
  get("name").oninput();
  get("name-form").onsubmit({preventDefault() {}});
  for (let i = 0; i < 5; i++) await settle();
  assert.notEqual(dialog.open, true, "a name in use is not confirmed");
  assert.equal(get("status").textContent, "“taken” is already in use.");
  assert.equal(page.document.activeElement, get("name"));
  assert.deepEqual(parked(page), []);
  get("name").value = "Errands";
  get("name").oninput();
  assert.equal(
    get("status").textContent,
    "Name this window to park it. You can reopen it from Contexts under this name.",
    "editing the name brings the park hint back",
  );

  get("name-form").onkeydown({key: "Escape", preventDefault() {}});
  assert.equal(get("name-form").hidden, true);
  assert.equal(get("status").textContent, "", "leaving the step removes the hint");
  assert.equal(page.document.activeElement, get("park"), "Esc returns to Park, not to rename");
  page.run("setRenaming(true)");
  assert.equal(get("name-form").children.at(-1), get("cancel-rename"), "renaming keeps Cancel last");
});

test("the sidebar says when a park left its window open, whichever page started it (#111, #98)", async () => {
  const page = sidebar({contexts: [{id: "work", windowId: 7, name: "Work"}], stored: {"askBeforeParking.v1": false}});
  const status = page.document.getElementById("status");
  page.run("windowId = 7");
  await page.run("render()");
  page.announce({windowStillOpen: 8, name: "Other"});
  assert.equal(status.textContent, "", "another window's notice is not shown here");
  page.announce({windowStillOpen: 7, name: "Work"});
  const expected =
    "Saved “Work”, but its window is still open.If a page asks whether to leave, choose Leave page to park the context.";
  assert.equal(status.textContent, expected);
  assert.equal(status.querySelector(".status-name").textContent, "Work");

  const failing = sidebar({
    contexts: [{id: "work", windowId: 7, name: "Work"}],
    stored: {"askBeforeParking.v1": false},
    replies: {"context.park": () => ({__error: {ok: false, error: "The tabs were saved…", code: "windowNotClosed"}})},
  });
  failing.run("windowId = 7");
  await failing.run("render()");
  await failing.run("saveContext(true)");
  assert.equal(failing.document.getElementById("status").textContent, expected, "the park's own reply says the same");

  // Named as it parked, an unnamed window that stayed open leaves the name field.
  const unnamed = sidebar({
    contexts: [],
    stored: {"askBeforeParking.v1": false},
    replies: {"context.park": () => ({__error: {ok: false, error: "The tabs were saved…", code: "windowNotClosed"}})},
  });
  unnamed.run("windowId = 7");
  await unnamed.run("render()");
  unnamed.document.getElementById("park").onclick();
  unnamed.document.getElementById("name").value = "Work";
  unnamed.document.getElementById("name-form").onsubmit({preventDefault() {}});
  for (let i = 0; i < 5; i++) await settle();
  assert.equal(unnamed.document.getElementById("status").textContent, expected);
  assert.equal(unnamed.document.getElementById("name-form").hidden, true);
  assert.equal(unnamed.document.getElementById("context-view").hidden, false);
});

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
  const label = option => option.children.find(child => child.className === "move-name").textContent;
  const names = () => list.children.map(label);
  const highlighted = () => label(list.children.find(option => option.getAttribute("aria-selected") === "true"));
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

// Counts the work instead of timing it, so a busy machine can't fail it (#236).
test("a repeat render of 2000 tabs touches one row and reads each tab only a few times", t => {
  const {run, stats} = sidebar();
  let reads = 0;
  const counted = tab =>
    new Proxy(tab, {
      get(target, property) {
        reads++;
        return target[property];
      },
    });
  const render = tabs => {
    reads = 0;
    Object.assign(stats, {created: 0, inserted: 0, removed: 0, attributes: 0});
    run("tabs => renderTree(tabs)")(tabs.map(counted));
    return {...stats, reads};
  };
  const tabs = makeTabs(2000);
  const first = render(tabs);
  tabs[1000].title = "Changed";
  const repeat = render(tabs);
  t.diagnostic(`first ${JSON.stringify(first)}, repeat ${JSON.stringify(repeat)}`);
  assert.ok(first.created >= 2000 * 5 && first.attributes >= 2000, "the first render builds every row");
  // The changed row takes 7 at most, so one more rebuilt row is too many.
  for (const work of ["created", "inserted", "removed", "attributes"]) {
    assert.ok(repeat[work] <= 7, `the repeat render: ${repeat[work]} ${work}`);
  }
  // A search through all tabs for each tab would be 2000 reads a tab.
  assert.ok(repeat.reads <= 2000 * 100, `the repeat render read the tabs' properties ${repeat.reads} times`);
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

const GROUPS = [
  {id: 7, title: "Lisbon", color: "blue", collapsed: false, note: "Flights booked"},
  {id: 8, title: "", color: "red", collapsed: true, note: ""},
];

// a, [b > c, d] in group 7, e, [f] in group 8.
function groupedTree(replies = {}, options = {}) {
  const page = sidebar({replies, ...options});
  const tabs = [
    ["a", null],
    ["b", null, 7],
    ["c", "b", 7],
    ["d", null, 7],
    ["e", null],
    ["f", null, 8],
  ].map(([id, parentId, groupId], index) => ({...makeTabs(1)[0], id, parentId, title: id, active: !index, groupId}));
  page.run(`windowId = 7; tabGroups = ${JSON.stringify(GROUPS)}; renderTree(${JSON.stringify(tabs)})`);
  const key = (id, name, extra = {}) => {
    const target = page.run(`rowCache.get("${id}").entry`);
    page.tree.onkeydown({key: name, target, preventDefault() {}, ...extra});
  };
  const sent = method => page.messages.filter(item => item.method === method).map(({params}) => ({...params}));
  return {...page, key, sent, tabs};
}

test("a group is one expandable tree item that holds its tabs' own tree", () => {
  const {tree} = groupedTree();
  const shape = treeItems(tree).map(item => [
    item.getAttribute("data-group-id") ?? item.getAttribute("data-tab-id"),
    item.getAttribute("aria-level"),
    item.getAttribute("aria-expanded"),
  ]);
  assert.deepEqual(shape, [
    ["a", "1", null],
    ["group:7", "1", "true"],
    ["b", "2", "true"],
    ["c", "3", null],
    ["d", "2", null],
    ["e", "1", null],
    ["group:8", "1", "false"],
  ]);
  const [, lisbon, , , , , unnamed] = treeItems(tree);
  assert.equal(lisbon.getAttribute("aria-label"), "Lisbon, tab group, 3 tabs");
  assert.equal(unnamed.getAttribute("aria-label"), "Unnamed group, tab group, 1 tab");
  assert.equal(lisbon.getAttribute("data-group-color"), "blue");
  assert.equal(lisbon.querySelector(".note-preview").hidden, true);
});

test("the group row works from the keyboard: fold, move, and close", async () => {
  const {run, key, sent} = groupedTree();
  key("group:7", "ArrowLeft");
  key("group:8", "Enter");
  assert.deepEqual(
    sent("group.update").map(({groupId, collapsed}) => [groupId, collapsed]),
    [
      [7, true],
      [8, false],
    ],
  );
  const shift = {altKey: true, shiftKey: true};
  key("group:7", "ArrowUp", shift);
  key("e", "ArrowUp", shift);
  key("e", "ArrowRight", shift);
  key("b", "ArrowLeft", shift);
  assert.deepEqual(sent("group.place"), [{windowId: 7, groupId: 7, targetId: "a", position: "before"}]);
  assert.deepEqual(
    sent("tab.place").map(({tabId, targetGroupId, position}) => [tabId, targetGroupId, position]),
    [
      ["e", 7, "before"],
      ["e", 7, "inside"],
      ["b", 7, "after"],
    ],
  );
  key("group:7", "ArrowRight", shift);
  assert.match(run('$("status").textContent'), /cannot go inside/);
  key("group:7", "Delete");
  assert.deepEqual(sent("group.close"), [{windowId: 7, groupId: 7, record: true}]);
});

test("a group's row takes the keys of its menu, and Mod+Z undoes its close (#92)", async () => {
  const page = groupedTree({"group.close": () => ({closed: 3, record: {id: "r1"}})});
  const {run, key, sent, document} = page;
  run("render = async () => {}");
  const opened = [];
  for (const id of ["move", "note", "group"]) {
    document.getElementById(`${id}-dialog`).showModal = () => opened.push(id);
  }
  document.querySelector = () => null;
  const press = (letter, extra) =>
    key("group:7", letter, {code: `Key${letter.toUpperCase()}`, ctrlKey: true, ...extra});
  press("e");
  press("i");
  press("M", {shiftKey: true});
  press("d");
  await settle();
  assert.deepEqual(opened, ["group", "note", "move"]);
  assert.equal(run("requestedGroup.id"), 7);
  assert.deepEqual(sent("tab.duplicate"), []);
  key("group:7", "Delete", {repeat: true});
  assert.deepEqual(sent("group.close"), []);
  key("group:7", "Delete");
  await settle();
  const target = run('rowCache.get("a").entry');
  for (const {type, listener} of page.windowListeners) {
    if (type === "keydown")
      listener({key: "z", code: "KeyZ", ctrlKey: true, target, preventDefault() {}, stopPropagation() {}});
  }
  await settle();
  assert.equal(sent("branch.undo").length, 1);
});

test("the group menu lists the shared actions with the colors on one line", async () => {
  const page = groupedTree();
  page.tree.oncontextmenu({target: page.run('rowCache.get("group:7").row'), preventDefault() {}});
  const menu = page.document.getElementById("tab-menu");
  const labels = menu.children.filter(item => item.tagName === "BUTTON").map(item => item.textContent);
  assert.deepEqual(labels, [
    "New tab in group",
    "Collapse group",
    "Rename group…",
    "Edit group note…",
    "Show note",
    "Move group to…",
    "Ungroup",
    "Close group",
  ]);
  const colors = menu.children.find(item => item.className === "menu-colors").children;
  assert.equal(colors.length, 9);
  assert.equal(colors[0].getAttribute("aria-checked"), "true");
  await colors[8].onclick();
  assert.deepEqual(page.sent("group.update"), [{windowId: 7, groupId: 7, color: "red"}]);
});

test("Add to group… lists the other groups in the same menu", async () => {
  const page = groupedTree({"group.add": () => ({added: 2})});
  const {menu} = openMenu(page, "b");
  menu.children.find(item => item.textContent === "Add to group…").onclick();
  assert.equal(menu.hidden, false);
  assert.deepEqual(
    menu.children.map(item => item.textContent),
    ["Unnamed group"],
  );
  await menu.children[0].onclick();
  assert.equal(menu.hidden, true);
  const [params] = page.sent("group.add");
  assert.equal(params.groupId, 8);
  assert.deepEqual([...params.tabIds], ["b"]);
});

test("search finds a group by its name or note and shows its tabs", () => {
  const {run, tree} = groupedTree();
  run('$("filter").value = "flights"; renderTree(lastTree)');
  const ids = treeItems(tree).map(item => item.getAttribute("data-group-id") ?? item.getAttribute("data-tab-id"));
  assert.deepEqual(ids, ["group:7", "b", "c", "d"]);
  assert.equal(tree.querySelector(".note-preview").hidden, false);
});

test("a group dragged from another window moves whole, and a tab dropped on a group's name joins it", async () => {
  const page = groupedTree({"group.move": () => ({moved: 3}), "tab.move": () => ({moved: 1})});
  const drop = (type, payload, target) => {
    const dataTransfer = {types: [type], getData: name => (name === type ? JSON.stringify(payload) : "")};
    const event = {target, clientX: 9, clientY: 2, dataTransfer, preventDefault() {}};
    page.tree.ondragover(event);
    page.tree.ondrop(event);
  };
  const header = page.run('rowCache.get("group:7").row');
  drop("application/x-context-tree-group", {windowId: 9, groupId: 3}, header);
  assert.deepEqual(page.sent("group.move"), [
    {windowId: 9, targetWindowId: 7, groupId: 3, targetGroupId: 7, position: "before"},
  ]);
  drop("application/x-context-tree-tab", {windowId: 9, tabId: "x", pinned: false}, header);
  const [{targetId, position, tabIds}] = page.sent("tab.move");
  assert.deepEqual([targetId, position, [...tabIds]], ["b", "before", ["x"]]);
});

// Drags a tab over `target` at `clientY`, where each row is 28px high, and returns where it shows that it would land:
// [row, position], with "in group" for the group's top level. `drop` then drops it there. With a `groupId`, it drags a group
// of another window.
function dragTab(page, {tabId, windowId, groupId}) {
  const type = `application/x-context-tree-${groupId ? "group" : "tab"}`;
  const payload = {windowId: windowId ?? 7, ...(groupId ? {groupId} : {tabId, pinned: false})};
  const dataTransfer = {
    types: [type],
    setData() {},
    getData: name => (name === type ? JSON.stringify(payload) : ""),
  };
  if (windowId === undefined) {
    const target = page.run(`rowCache.get("${tabId}").row`).querySelector(".tab");
    page.tree.ondragstart({target, clientX: 0, clientY: 0, dataTransfer});
  }
  const event = (target, clientY) => ({target, clientX: 9, clientY, dataTransfer, preventDefault() {}});
  return {
    over(target, clientY) {
      page.tree.ondragover(event(target, clientY));
      const marked = page.run("dropTargetRow");
      if (!marked) return null;
      const entry = marked.closest('[role="treeitem"]');
      const lit = treeItems(page.tree).filter(item => item.hasAttribute("data-drop-into"));
      return [
        entry?.dataset.tabId ?? entry?.dataset.groupId ?? "tree",
        marked.dataset.dropTarget,
        ...lit.map(item => `in ${item.dataset.groupId}`),
      ];
    },
    drop(target, clientY) {
      page.messages.length = 0;
      page.tree.ondrop(event(target, clientY));
      const {method, params} = page.messages.find(message => /^(tab|group)\.(place|move)$/.test(message.method)) ?? {};
      const {targetId, targetGroupId, position} = params ?? {};
      return [method, targetId ?? targetGroupId, position];
    },
  };
}

test("a group dragged from another window shows where it goes, and goes there (#273)", () => {
  const replies = {"group.move": () => ({moved: 3})};
  const page = groupedTree(replies);
  const row = id => page.run(`rowCache.get("${id}").row`);
  const drag = dragTab(page, {windowId: 9, groupId: 3});
  for (const [target, clientY, mark, place] of [
    [row("a"), 2, ["a", "before"], ["a", "before"]],
    [row("a"), 26, ["a", "after"], ["a", "after"]],
    [row("c"), 2, ["group:7", "before"], [7, "before"]],
    [row("d"), 26, ["group:7", "after"], [7, "after"]],
    [page.tree, 140, ["group:8", "after"], [8, "after"]],
  ]) {
    assert.deepEqual(drag.over(target, clientY), mark);
    assert.deepEqual(drag.drop(target, clientY), ["group.move", ...place]);
    assert.equal(page.run("dropTargetRow"), undefined);
  }

  const pinned = sidebar({replies});
  const tabs = makeTabs(2).map((tab, index) => ({...tab, id: `p${index}`, pinned: true, active: !index}));
  pinned.run(`windowId = 7; tabGroups = []; renderTree(${JSON.stringify(tabs)})`);
  const onPinned = dragTab(pinned, {windowId: 9, groupId: 3});
  const first = pinned.run('rowCache.get("p0").row');
  assert.equal(onPinned.over(first, 2), null, "not among the pinned tabs");
  assert.deepEqual(onPinned.drop(first, 2), [undefined, undefined, undefined]);
  assert.deepEqual(onPinned.over(pinned.tree, 140), ["tree", "append"], "below them it goes to the end");
  assert.deepEqual(onPinned.drop(pinned.tree, 140), ["group.move", undefined, undefined]);
});

test("a dragged tab has places at a group's top level, and shows which one it would take (#276)", () => {
  const page = groupedTree();
  const row = id => page.run(`rowCache.get("${id}").row`);
  const item = id => page.run(`rowCache.get("${id}").entry`);
  const list = page.run('rowCache.get("group:7").group');
  const drag = dragTab(page, {tabId: "a"});

  assert.deepEqual(drag.over(row("group:7"), 2), ["group:7", "before"]);
  assert.deepEqual(drag.over(item("group:7"), -1), ["group:7", "before"], "the edge of the card");
  assert.deepEqual(drag.over(row("group:7"), 14), ["b", "before", "in group:7"], "the name of an open group");
  assert.deepEqual(drag.over(item("b"), -2), ["b", "before", "in group:7"], "the gap under the name");
  assert.deepEqual(drag.over(row("b"), 2), ["b", "before", "in group:7"]);
  assert.deepEqual(drag.over(row("b"), 14), ["b", "inside"], "a child");
  assert.deepEqual(drag.over(row("c"), 2), ["c", "before"], "a child, beside another one");
  assert.deepEqual(drag.over(row("d"), 14), ["d", "inside"]);
  assert.deepEqual(drag.over(row("d"), 19), ["d", "after", "in group:7"], "the last row has a larger bottom edge");
  assert.deepEqual(drag.over(row("b"), 19), ["b", "inside"], "other rows keep theirs");
  assert.deepEqual(drag.over(list, 30), ["d", "after", "in group:7"], "the edge of the card");
  assert.deepEqual(drag.over(item("e"), -2), ["group:7", "after"], "below the card");
  assert.deepEqual(drag.over(row("group:8"), 14), ["group:8", "inside", "in group:8"], "the name of a collapsed group");
  assert.deepEqual(drag.over(row("e"), 14), ["e", "inside"]);

  assert.deepEqual(drag.drop(row("group:7"), 14), ["tab.place", "b", "before"]);
  assert.equal(treeItems(page.tree).filter(entry => entry.hasAttribute("data-drop-into")).length, 0);
  assert.deepEqual(dragTab(page, {tabId: "a"}).drop(list, 30), ["tab.place", "d", "after"]);
  assert.deepEqual(dragTab(page, {tabId: "a"}).drop(item("e"), -2), ["tab.place", 7, "after"]);
});

test("the gap around a group is outside it (#276)", () => {
  const page = groupedTree();
  const row = id => page.run(`rowCache.get("${id}").row`);
  let around = {};
  page.document.elementFromPoint = (_, y) => (y !== 20 && around[y < 20 ? "above" : "below"]) || page.tree;
  const drag = dragTab(page, {tabId: "e"});
  around = {above: row("d")};
  assert.deepEqual(drag.over(page.tree, 20), ["group:7", "after"]);
  around = {above: row("a"), below: row("group:7")};
  assert.deepEqual(drag.over(page.tree, 20), ["group:7", "before"]);
  around = {above: row("a"), below: row("e")};
  assert.equal(drag.over(page.tree, 20), null);

  const other = dragTab(page, {tabId: "x", windowId: 9});
  page.run("endTabDrag()");
  around = {above: row("d")};
  assert.deepEqual(other.over(page.tree, 20), ["e", "before"], "from another window, beside the tab next to the group");
  assert.deepEqual(other.drop(page.tree, 20), ["tab.move", "e", "before"]);
});

test("the drop mark goes away when the drag leaves the list or ends (#335)", () => {
  const channels = [];
  const source = groupedTree({}, {channels});
  const page = groupedTree({}, {channels});
  const {document} = page;
  const send = (type, event) => {
    for (const item of document.listeners.filter(item => item.type === type)) item.listener(event);
  };
  const row = id => page.run(`rowCache.get("${id}").row`);
  const marked = () => page.run("Boolean(dropTargetRow || dropCard)");
  const drag = dragTab(page, {tabId: "x", windowId: 9});
  const mark = () => {
    drag.over(row("d"), 19);
    assert.equal(marked(), true);
  };

  mark();
  send("dragexit", {target: row("d"), relatedTarget: row("e")});
  send("dragover", {target: row("e")});
  assert.equal(marked(), true, "still over the list");
  send("dragexit", {target: document, relatedTarget: null});
  assert.equal(marked(), false, "onto the page, another window, or the desktop");
  page.main.onscroll();
  assert.equal(marked(), false, "and scrolling later does not bring it back");

  mark();
  send("dragover", {target: document.getElementById("status")});
  assert.equal(marked(), false, "onto the status line");

  mark();
  source.tree.ondragend();
  assert.equal(marked(), false, "ended in the window it came from, with Esc");

  dragTab(source, {tabId: "a"});
  mark();
  source.windowListeners.find(item => item.type === "pagehide").listener();
  assert.equal(marked(), false, "the window it came from closed");
});

test("the drop mark moves when the list scrolls or changes under a resting tab (#336)", () => {
  const page = groupedTree();
  const row = id => page.run(`rowCache.get("${id}").row`);
  let under;
  page.document.elementFromPoint = () => row(under);
  for (const source of [{tabId: "a"}, {tabId: "x", windowId: 9}]) {
    const drag = dragTab(page, source);
    const marked = () => page.run("dropTargetRow?.parentElement.dataset.tabId");
    drag.over(row("e"), 14);
    assert.equal(marked(), "e");
    under = "d";
    page.main.onscroll();
    assert.equal(marked(), "d");
    assert.deepEqual(drag.drop(row("d"), 14).slice(1), ["d", "inside"]);
    page.main.onscroll();
    assert.equal(marked(), undefined, "the drag is over");
  }

  dragTab(page, {tabId: "x", windowId: 9}).over(row("e"), 14);
  under = "e";
  page.run(`renderTree(lastTree.map(tab => ({...tab, title: tab.title + "!"})))`);
  assert.equal(row("e").dataset.dropTarget, "inside", "a row that is drawn again keeps the mark");
});

test("a dragged tab is accepted where it has no place, because the list can scroll one under it (#336)", () => {
  const page = groupedTree();
  const target = page.run('rowCache.get("a").row');
  const accepted = type => {
    let prevented = false;
    const dataTransfer = {types: [type]};
    page.tree.ondragover({target, clientX: 9, clientY: 14, dataTransfer, preventDefault: () => (prevented = true)});
    return prevented;
  };
  dragTab(page, {tabId: "a"});
  assert.equal(accepted("application/x-context-tree-tab"), true, "over itself");
  assert.equal(page.run("dropTargetRow"), undefined);
  page.messages.length = 0;
  page.tree.ondrop({
    target,
    clientX: 9,
    clientY: 14,
    dataTransfer: {types: [], getData: () => ""},
    preventDefault() {},
  });
  assert.deepEqual(page.messages, [], "a drop there does nothing");
  page.tree.ondragend();
  assert.equal(accepted("text/uri-list"), false, "a link from a page");
});

test("the gaps between rows and above the first one are places too, also from another window (#342)", () => {
  const page = groupedTree();
  const item = id => page.run(`rowCache.get("${id}").entry`);
  const list = page.run('rowCache.get("b").group');
  let level;
  page.document.elementFromPoint = () => level;
  for (const source of [{tabId: "f", windowId: 9}, {tabId: "e"}]) {
    const drag = dragTab(page, source);
    const method = source.windowId ? "tab.move" : "tab.place";
    level = item("a");
    assert.deepEqual(drag.over(item("a"), 0), ["a", "before"], "the gap above the first row");
    assert.deepEqual(drag.over(page.main, -4), ["a", "before"], "the space above the list");
    assert.deepEqual(drag.drop(page.main, -4), [method, "a", "before"]);
  }
  const drag = dragTab(page, {tabId: "x", windowId: 9});
  level = item("e");
  assert.deepEqual(drag.over(item("e"), -2), ["e", "before"]);
  level = page.run('rowCache.get("c").row');
  assert.deepEqual(drag.over(list, 14), ["c", "inside"], "beside a row, in the indentation");
});

test("a pinned tab goes beside or into pinned tabs only (#347)", () => {
  const page = groupedTree();
  const tabs = [
    {...page.tabs[0], id: "p", title: "p", pinned: true},
    {...page.tabs[0], id: "q", title: "q", pinned: true, active: false},
    ...page.tabs.map(tab => ({...tab, active: false})),
  ];
  page.run(`renderTree(${JSON.stringify(tabs)})`);
  const row = id => page.run(`rowCache.get("${id}").row`);
  const drag = dragTab(page, {tabId: "q"});
  assert.deepEqual(drag.over(row("p"), 14), ["p", "inside"]);
  assert.equal(drag.over(row("e"), 14), null);
  assert.equal(drag.over(row("b"), 14), null);
  assert.deepEqual(drag.drop(row("p"), 14), ["tab.place", "p", "inside"]);
});

test("the bottom edge of a group that ends in a branch is its top level (#276)", () => {
  const page = groupedTree();
  const tabs = page.tabs.filter(({id}) => id !== "d");
  page.run(`renderTree(${JSON.stringify(tabs)})`);
  const row = id => page.run(`rowCache.get("${id}").row`);
  const drag = dragTab(page, {tabId: "e"});
  assert.deepEqual(drag.over(row("c"), 14), ["c", "inside"]);
  assert.deepEqual(drag.over(row("c"), 20), ["b", "after", "in group:7"]);
  assert.deepEqual(drag.drop(row("c"), 20), ["tab.place", "b", "after"]);
  const child = dragTab(page, {tabId: "c"});
  assert.deepEqual(child.over(row("c"), 20), ["b", "after", "in group:7"], "the child itself moves out of its parent");
  page.run("endTabDrag()");
  assert.equal(dragTab(page, {tabId: "b"}).over(row("c"), 20), null, "a branch does not move after itself");
});

test("Shift+arrows select across a group's name, both ways", () => {
  const {run, key} = groupedTree();
  const shift = {shiftKey: true};
  const selected = () => Array.from(run("[...selection]")).sort().join("");
  key("a", "ArrowDown", shift);
  assert.equal(selected(), "a");
  assert.equal(run("focusedId"), "group:7");
  key("group:7", "ArrowDown", shift);
  key("b", "ArrowDown", shift);
  assert.equal(selected(), "abc");
  key("c", "ArrowUp", shift);
  key("b", "ArrowUp", shift);
  assert.equal(selected(), "a", "going back over the name takes the group's first tab out");

  run("setSelectionMode(false)");
  key("e", "ArrowUp", shift);
  assert.equal(selected(), "de");
  run("setSelectionMode(false)");
  key("group:7", "ArrowDown", shift);
  assert.equal(selected(), "b", "a range that starts on a group's name starts at the next tab");
});

test("closing a group's only tab moves the focus to a row that stays", () => {
  const {run, key} = groupedTree();
  run('tabGroups[1].collapsed = false; renderTree(lastTree); focusRow("f")');
  key("f", "Delete");
  assert.equal(run("focusedId"), "e");
});

const WORK = {cookieStoreId: "firefox-container-2", name: "Work", colorCode: "#f4682c", iconUrl: "resource://c/b.svg"};
const PERSONAL = {
  cookieStoreId: "firefox-container-1",
  name: "Personal",
  colorCode: "#455fe7",
  iconUrl: "resource://c/p.svg",
};

async function containerTree(containers = [PERSONAL, {...WORK}]) {
  const page = sidebar({containers});
  await settle();
  const tabs = makeTabs(3);
  tabs[0].cookieStoreId = WORK.cookieStoreId;
  tabs[1].url = "about:config";
  page.run(`windowId = 7; renderTree(${JSON.stringify(tabs)})`);
  const menu = page.document.getElementById("tab-menu");
  const open = id => {
    page.run(`openTabMenu({preventDefault() {}}, tabsById.get("${id}"), rowCache.get("${id}").row)`);
    return label => menu.querySelectorAll("button").find(button => button.textContent === label);
  };
  const labels = () => menu.querySelectorAll("button").map(button => button.textContent);
  return {...page, open, labels, containers};
}

test("a tab in a container shows its icon and says its name, and follows a change in Firefox", async () => {
  const {tree, containers, containersChanged} = await containerTree();
  const [first, second] = treeItems(tree);
  const mark = first.querySelector(".container-mark");
  assert.equal(mark.title, "Container: Work");
  assert.equal(mark.style["--container-icon"], 'url("resource://c/b.svg")');
  assert.match(first.getAttribute("aria-description"), /^Container: Work/);
  assert.equal(second.querySelector(".container-mark"), null);

  containers[1].name = "Office";
  await containersChanged();
  assert.equal(first.querySelector(".container-mark").title, "Container: Office");
  containers.pop();
  await containersChanged();
  assert.equal(first.querySelector(".container-mark"), null);
});

test("the tab menu opens a new tab in a container or reopens the tab in another one", async () => {
  const {document, open, labels, messages} = await containerTree();
  const sent = method => messages.filter(item => item.method === method).map(({params}) => ({...params}));
  assert.equal(open("t1")("Reopen in container…").disabled, true, "Firefox does not open about:config in a container");
  open("t0")("Reopen in container…").onclick();
  assert.deepEqual(labels(), ["No container", "Personal"], "the tab's own container is no choice");
  open("t0")("New tab in container…").onclick();
  assert.deepEqual(labels(), ["No container", "Personal", "Work"]);
  assert.deepEqual(sent("tab.open"), [], "nothing happens before a container is chosen");
  await document.getElementById("tab-menu").querySelectorAll("button").at(-1).onclick();
  assert.deepEqual(sent("tab.open"), [
    {windowId: 7, url: "about:newtab", afterId: "t0", containerId: WORK.cookieStoreId},
  ]);
});

test("without containers the tab menu has no container actions", async () => {
  const {open} = await containerTree([]);
  const item = open("t0");
  assert.equal(item("New tab in container…"), undefined);
  assert.equal(item("Reopen in container…"), undefined);
});

// A root with two children, one of them a parent too, and a root without children.
const branchTabs = () => [
  tab("root", null, {active: true}),
  tab("child", "root"),
  tab("grandchild", "child"),
  tab("leaf", null),
];
function tab(id, parentId, extra = {}) {
  return {...makeTabs(1)[0], id, title: id, parentId, active: false, folded: false, ...extra};
}

function clicker(page) {
  const row = id => treeItems(page.tree).find(entry => entry.dataset.tabId === id);
  const calls = () =>
    page.messages.filter(({v}) => v === 1).map(({method, params}) => [method, params.tabId, params.folded]);
  return {
    row,
    calls,
    click: async (id, extra = {}, selector = ".tab") => {
      const before = calls().length;
      page.tree.onclick({target: row(id).querySelector(selector), detail: 1, ...extra});
      await settle();
      return calls().slice(before);
    },
  };
}

test("a click on the current tab folds or expands its branch, and a click on another tab only shows it (#277)", async () => {
  const page = sidebar();
  await settle();
  const tabs = branchTabs();
  page.run(`renderTree(${JSON.stringify(tabs)})`);
  const {row, click} = clicker(page);
  assert.deepEqual(await click("root"), [["tab.fold", "root", true]]);
  assert.match(row("root").querySelector(".tab").title, / · Click again to collapse$/);
  assert.deepEqual(await click("child"), [["tab.focus", "child", undefined]]);
  assert.doesNotMatch(row("child").querySelector(".tab").title, /Click again/);

  tabs[0].folded = true;
  page.run(`refreshTree(${JSON.stringify(tabs)})`);
  assert.match(row("root").querySelector(".tab").title, / · Click again to expand$/);
  assert.deepEqual(await click("root"), [["tab.fold", "root", false]]);

  // Only the active tab changes, so the rows are not rendered again.
  tabs[0].active = false;
  tabs[3].active = true;
  page.run(`refreshTree(${JSON.stringify(tabs)})`);
  assert.deepEqual(await click("root"), [["tab.focus", "root", undefined]]);
  assert.doesNotMatch(row("root").querySelector(".tab").title, /Click again/);
  assert.deepEqual(await click("leaf"), [["tab.focus", "leaf", undefined]], "nothing to fold");

  Object.assign(tabs[0], {active: true, note: "Main repo"});
  tabs[3].active = false;
  await page.changeStorage({"sidebarAlwaysShowNotes.v1": {newValue: true}});
  await settle();
  page.run(`refreshTree(${JSON.stringify(tabs)})`);
  assert.deepEqual(
    await click("root", {}, ".note-preview"),
    [["tab.fold", "root", false]],
    "a note is part of its row",
  );
});

test("the second click of a double click does not fold the tab that the first one opened (#277)", async () => {
  const page = sidebar();
  await settle();
  const tabs = branchTabs();
  tabs[0].active = false;
  tabs[3].active = true;
  page.run(`renderTree(${JSON.stringify(tabs)})`);
  const {click} = clicker(page);
  await click("root");
  tabs[0].active = true;
  tabs[3].active = false;
  page.run(`refreshTree(${JSON.stringify(tabs)})`);
  assert.deepEqual(await click("root", {detail: 2}), [["tab.focus", "root", undefined]]);
  assert.deepEqual(await click("root"), [["tab.fold", "root", true]], "a later click does");
});

test("a click on the current tab only shows it in search results, in selection mode, and with the setting off (#277)", async () => {
  const page = sidebar();
  await settle();
  const tabs = branchTabs();
  const {click, row} = clicker(page);
  page.document.getElementById("filter").value = "child";
  page.run(`renderTree(${JSON.stringify(tabs)})`);
  assert.deepEqual(await click("root"), [["tab.focus", "root", undefined]]);
  page.document.getElementById("filter").value = "";
  page.run(`renderTree(${JSON.stringify(tabs)})`);

  await page.changeStorage({"sidebarClickFolds.v1": {newValue: false}});
  await settle();
  assert.deepEqual(await click("root"), [["tab.focus", "root", undefined]]);
  assert.doesNotMatch(row("root").querySelector(".tab").title, /Click again/);
  await page.changeStorage({"sidebarClickFolds.v1": {newValue: true}});
  await settle();

  page.run("setSelectionMode(true)");
  assert.deepEqual(await click("root"), []);
});

test("collapse buttons know how many tabs are inside, and the tree follows the setting for their place (#277)", async () => {
  const page = sidebar();
  await settle();
  assert.equal(page.tree.dataset.foldButton, "icon");
  const tabs = branchTabs();
  page.run(`renderTree(${JSON.stringify(tabs)})`);
  const {row} = clicker(page);
  assert.equal(row("root").querySelector(".twist").dataset.count, "2");
  assert.equal(row("child").querySelector(".twist").dataset.count, "1");
  assert.equal(row("leaf").querySelector(".twist"), null);
  tabs.push(tab("late", "child"));
  page.run(`renderTree(${JSON.stringify(tabs)})`);
  assert.equal(row("root").querySelector(".twist").dataset.count, "3");
  await page.changeStorage({"sidebarFoldButton.v1": {newValue: "count"}});
  await settle();
  assert.equal(page.tree.dataset.foldButton, "count");
});

test("the context's note opens under the toolbar, and stays open while every note shows", async () => {
  const contexts = [{id: "work", windowId: 7, name: "Work", note: "Plan: https://example.com/plan"}];
  const page = sidebar({contexts});
  await settle();
  const get = id => page.document.getElementById(id);
  const button = get("context-note");
  const view = get("context-note-view");
  page.run("windowId = 7");
  await page.run("render()");
  assert.equal(view.hidden, true, "closed at first, like a tab's note");
  assert.equal(button.getAttribute("aria-expanded"), "false");

  button.onclick();
  assert.equal(view.hidden, false);
  assert.equal(get("context-note-text").textContent, "Plan: https://example.com/plan");
  assert.equal(button.getAttribute("aria-expanded"), "true");
  assert.equal(button.title, "Hide context note");

  contexts[0].note = "Changed elsewhere";
  await page.run("render()");
  assert.equal(get("context-note-text").textContent, "Changed elsewhere");
  button.onclick();
  assert.equal(view.hidden, true);

  await page.changeStorage({"sidebarAlwaysShowNotes.v1": {newValue: true}});
  assert.equal(view.hidden, false);
  assert.equal(button.hidden, true, "nothing to toggle, as with a tab's note icon");
  contexts[0].note = "";
  await page.run("render()");
  assert.equal(view.hidden, true);
  assert.equal(button.hidden, false, "adding a note still works");
  contexts[0].note = "Back";
  await page.run("render()");
  await page.changeStorage({"sidebarAlwaysShowNotes.v1": {newValue: false}});
  assert.equal(view.hidden, true);

  button.onclick();
  contexts[0] = {id: "home", windowId: 7, name: "Home", note: "Another note"};
  await page.run("render()");
  assert.equal(view.hidden, true, "another context's note starts closed");
});

test("a link in a note opens a tab and does nothing else", async () => {
  const contexts = [{id: "work", windowId: 7, name: "Work", note: "https://example.com/context"}];
  const tabs = makeTabs(2);
  tabs[0].note = "See https://example.com/a and https://example.com/b.";
  const stored = {"sidebarAlwaysShowNotes.v1": true};
  const page = sidebar({contexts, stored, replies: {"tree.get": () => tabs}});
  await settle();
  page.run("windowId = 7");
  await page.run("render()");
  const links = page.tree.querySelectorAll(".note-link");
  assert.deepEqual(
    links.map(link => link.getAttribute("href")),
    ["https://example.com/a", "https://example.com/b"],
  );
  const [context] = page.document.getElementById("context-note-text").querySelectorAll(".note-link");
  const sent = async (handler, target, extra = {}) => {
    page.messages.length = 0;
    let prevented = false;
    const preventDefault = () => {
      prevented = true;
    };
    handler({target, button: 0, preventDefault, ...extra});
    await settle();
    const calls = page.messages
      .filter(({method}) => method.startsWith("tab."))
      .map(({method, params}) => [method, params]);
    return structuredClone({prevented, calls});
  };
  const opens = params => ({prevented: true, calls: [["tab.open", {windowId: 7, ...params}]]});
  const {onclick, onauxclick} = page.tree;
  assert.deepEqual(await sent(onclick, links[0]), opens({url: "https://example.com/a", active: true, parentId: "t0"}));
  const background = opens({url: "https://example.com/b", active: false, parentId: "t0"});
  assert.deepEqual(await sent(onclick, links[1], {metaKey: true}), background);
  assert.deepEqual(await sent(onclick, links[1], {ctrlKey: true}), background);
  assert.deepEqual(await sent(onauxclick, links[1], {button: 1}), background);
  assert.deepEqual(await sent(onauxclick, links[1], {button: 2}), {prevented: false, calls: []});
  const view = page.document.getElementById("context-note-text");
  assert.deepEqual(await sent(view.onclick, context), opens({url: "https://example.com/context", active: true}));

  const menu = openMenu(page, "t0");
  assert.ok(menu.labels.includes("Open link in note…"));
});

// A sidebar of `tabs` with key presses as the page gets them: the window first, then the tree or the search field.
function keyboard({platform = "Linux", tabs = makeTabs(10), replies = {}} = {}) {
  const page = sidebar({platform, replies});
  const {run, tree, document, windowListeners, messages} = page;
  run(`windowId = 7; render = async () => {}; renderTree(${JSON.stringify(tabs)})`);
  let dialog = null;
  document.querySelector = selector => (selector === "dialog[open]" ? dialog : null);
  for (const id of ["move", "note", "tab-name", "group"]) {
    document.getElementById(`${id}-dialog`).showModal = () => {
      dialog = id;
    };
  }
  const filter = document.getElementById("filter");
  filter.closest = selector => (selector.includes("input") ? filter : null);
  const item = id => treeItems(tree).find(entry => entry.dataset.tabId === id);
  const press = (target, key, extra = {}) => {
    let prevented = false;
    let stopped = false;
    const event = {
      key,
      code: /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : key,
      target,
      ...extra,
      preventDefault: () => {
        prevented = true;
      },
      stopPropagation: () => {
        stopped = true;
      },
    };
    for (const {type, listener} of windowListeners) if (type === "keydown") listener(event);
    if (!stopped) (target === filter ? filter : tree).onkeydown(event);
    return prevented;
  };
  const mod = platform === "MacIntel" ? {metaKey: true} : {ctrlKey: true};
  return {
    ...page,
    item,
    press,
    filter,
    mod,
    pressMod: (target, key, extra) => press(target, key, {...mod, ...extra}),
    dialog: () => dialog,
    closeDialog: () => {
      dialog = null;
    },
    sent: method => structuredClone(messages.filter(message => message.method === method).map(({params}) => params)),
  };
}

for (const platform of ["Linux", "MacIntel"]) {
  test(`the tree's keys run the actions of the row's menu (${platform}, #92)`, async () => {
    const h = keyboard({platform});
    const row = h.item("t1");
    for (const [key, extra, dialog] of [
      ["e", h.mod, "tab-name"],
      ["F2", {}, "tab-name"],
      ["i", h.mod, "note"],
      ["M", {...h.mod, shiftKey: true}, "move"],
    ]) {
      assert.equal(h.press(row, key, {...extra, repeat: true}), true);
      await settle();
      assert.equal(h.dialog(), null, `held ${key}`);
      assert.equal(h.press(row, key, extra), true);
      await settle();
      assert.equal(h.dialog(), dialog, key);
      h.closeDialog();
    }
    assert.deepEqual(structuredClone(h.run("requestedMove")), ["t1"]);
    assert.equal(h.pressMod(row, "d"), true);
    assert.equal(h.pressMod(row, "d", {repeat: true}), true);
    await settle();
    assert.deepEqual(h.sent("tab.duplicate"), [{windowId: 7, tabIds: ["t1"]}]);
    assert.equal(h.pressMod(row, "d", {isComposing: true}), false);
    assert.equal(h.pressMod(row, "d", {altKey: true, getModifierState: () => true}), false, "AltGr");
    assert.equal(h.press(h.filter, "e", h.mod), false, "not from the search field");
  });
}

test("with several tabs selected, the keys follow the menu: move and duplicate all, rename none (#92)", async () => {
  const h = keyboard();
  h.run('setSelectionMode(true); toggleTab("t1"); toggleTab("t2")');
  const row = h.item("t1");
  h.pressMod(row, "e");
  await settle();
  assert.equal(h.dialog(), null, "the menu has no Rename for a selection");
  h.pressMod(row, "d");
  h.pressMod(row, "M", {shiftKey: true});
  await settle();
  assert.deepEqual(h.sent("tab.duplicate"), [{windowId: 7, tabIds: ["t1", "t2"]}]);
  assert.deepEqual(structuredClone(h.run("requestedMove")), ["t1", "t2"]);
});

test("the tab menu shows each action's key the platform's way, and the keys work while it is open (#92)", async () => {
  for (const [platform, expected] of [
    [
      "Linux",
      {
        "Duplicate tab": ["Ctrl+D", "Control+D"],
        "Rename tab…": ["Ctrl+E", "Control+E"],
        "Add note…": ["Ctrl+I", "Control+I"],
        "Move tab to…": ["Ctrl+Shift+M", "Control+Shift+M"],
        "Close tab": ["Del", "Delete"],
      },
    ],
    [
      "MacIntel",
      {
        "Duplicate tab": ["⌘D", "Meta+D"],
        "Rename tab…": ["⌘E", "Meta+E"],
        "Add note…": ["⌘I", "Meta+I"],
        "Move tab to…": ["⇧⌘M", "Shift+Meta+M"],
        "Close tab": ["⌫", "Backspace"],
      },
    ],
  ]) {
    const h = keyboard({platform});
    const keys = id =>
      Object.fromEntries(
        openMenu(h, id)
          .menu.children.filter(item => item.dataset.keys)
          .map(item => [item.textContent, [item.dataset.keys, item.getAttribute("aria-keyshortcuts")]]),
      );
    assert.deepEqual(keys("t1"), expected);
    const {menu} = openMenu(h, "t1");
    menu.onkeydown({key: "d", code: "KeyD", ...h.mod, repeat: true, preventDefault() {}});
    menu.onkeydown({key: "d", code: "KeyD", ...h.mod, preventDefault() {}});
    await settle();
    assert.equal(h.sent("tab.duplicate").length, 1);
    assert.equal(menu.hidden, true);

    h.run('setSelectionMode(true); toggleTab("t1"); toggleTab("t2")');
    assert.equal("Close selected tabs" in keys("t1"), false, "the close key takes one tab, not the selection");
  }
  const tabs = makeTabs(5);
  tabs[0].folded = true;
  const folded = openMenu(keyboard({tabs}), "t0").menu.children;
  assert.equal(folded.find(item => item.textContent === "Close branch").dataset.keys, "Del");
});

test("the delete key of a Mac keyboard closes the focused tab, and a held key closes one (#300, #265)", async () => {
  for (const [platform, key, closes] of [
    ["MacIntel", "Backspace", true],
    ["MacIntel", "Delete", true],
    ["Linux", "Delete", true],
    ["Linux", "Backspace", false],
  ]) {
    const h = keyboard({platform});
    assert.equal(h.press(h.item("t2"), key), closes);
    assert.equal(h.press(h.item("t3"), key, {repeat: true}), closes);
    await settle();
    assert.deepEqual(
      h.sent("tab.close").map(({tabIds}) => tabIds),
      closes ? [["t2"]] : [],
      `${platform} ${key}`,
    );
  }
});

test("Mod+Z undoes what the last sidebar action closed, with the record of that close (#92)", async () => {
  for (const platform of ["Linux", "MacIntel"]) {
    let closes = 0;
    const h = keyboard({
      platform,
      replies: {
        "tab.close": () => ({closed: 1, record: {id: `r${++closes}`}}),
        "branch.undo": () => ({windowId: 7, restored: 1}),
      },
    });
    const row = h.item("t3");
    assert.equal(h.pressMod(row, "z"), false, "nothing was closed here yet");
    h.press(h.item("t2"), "Delete");
    await settle();
    assert.equal(h.sent("tab.close")[0].record, true);
    assert.equal(h.pressMod(h.filter, "z"), false, "a text field keeps its own undo");
    assert.equal(h.pressMod(row, "z", {repeat: true}), true);
    assert.equal(h.pressMod(row, "z"), true);
    await settle();
    assert.deepEqual(h.sent("branch.undo"), [{windowId: 7, record: {id: "r1"}}]);
    assert.equal(h.pressMod(row, "z"), false, "once");

    h.press(h.item("t2"), "Delete");
    await settle();
    h.press(row, "Enter");
    await settle();
    assert.equal(h.pressMod(row, "z"), false, "showing a tab was the last action");
    assert.equal(h.sent("branch.undo").length, 1);
  }
});

test("closing a tab, a branch, a selection or a group keeps the keyboard in the sidebar (#328)", async () => {
  const h = keyboard({
    replies: {
      "tab.close": () => ({closed: 1, record: {id: "r"}}),
      "group.close": () => ({closed: 1, record: {id: "r"}}),
    },
  });
  h.run("var kept = []; keepKeyboard = (id, close) => { kept.push(id); return close(); }");
  h.press(h.item("t2"), "Delete");
  await settle();
  h.run(`closeTabs([{id: "t3"}], true); groupOperations.close({id: 5})`);
  h.run(`selection.add("t4")`);
  h.document.getElementById("close-selected").onclick();
  await settle();
  assert.equal(h.sent("tab.close").length + h.sent("group.close").length, 4);
  assert.deepEqual(structuredClone(h.run("kept")), [7, 7, 7, 7]);
});

test("undoing the close of the current tab keeps the keyboard in the tree, on its row (#447)", async () => {
  for (const active of [true, false]) {
    const h = keyboard({
      replies: {
        "tab.close": () => ({closed: 1, record: {id: "r", tabs: [{id: "t2", active}]}}),
        "branch.undo": () => ({windowId: 7, restored: 1}),
      },
    });
    h.run("var kept = []; keepKeyboard = (id, run, reopened) => { kept.push(reopened ?? null); return run(); }");
    h.press(h.item("t2"), "Delete");
    await settle();
    const show = tabs => h.run(`renderTree(${JSON.stringify(tabs)})`);
    show(makeTabs(10).filter(tab => tab.id !== "t2"));
    h.run(`focusRow("t3")`);
    h.pressMod(h.item("t3"), "z");
    await settle();
    show(makeTabs(10));
    assert.equal(h.sent("branch.undo").length, 1);
    assert.deepEqual(structuredClone(h.run("kept")), active ? [null, "t2"] : [null]);
    assert.equal(h.document.activeElement.dataset.tabId, active ? "t2" : "t3");
  }
});

test("after an undo that failed, Mod+Z tries again, and it says when the tabs are open already (#92)", async () => {
  const outcomes = [
    {__error: {ok: false, error: "Could not open the tab.", code: "", params: []}},
    {windowId: 7, restored: 0},
  ];
  const h = keyboard({
    replies: {
      "tab.close": () => ({closed: 1, record: {id: "r"}}),
      "branch.undo": () => outcomes.shift(),
    },
  });
  const status = () => h.document.getElementById("status").textContent;
  h.press(h.item("t2"), "Delete");
  await settle();
  h.pressMod(h.item("t3"), "z");
  await settle();
  assert.equal(status(), "Could not open the tab.");
  assert.equal(h.pressMod(h.item("t3"), "z"), true);
  await settle();
  assert.equal(h.sent("branch.undo").length, 2);
  assert.equal(status(), "These tabs are already open again.");
  assert.equal(h.pressMod(h.item("t3"), "z"), false);
});

test("Backspace corrects type-to-find, and closes a tab only after a pause or another key (#300)", async () => {
  for (const platform of ["MacIntel", "Linux"]) {
    const tabs = makeTabs(5).map((tab, index) => ({
      ...tab,
      parentId: null,
      title: ["Alps", "Oak and yew", "Olive", "Oat field", "Pine"][index],
    }));
    const h = keyboard({platform, tabs});
    const at = () => h.document.activeElement;
    const closed = () => h.sent("tab.close").length;
    h.item("t0").focus();
    for (const letter of "oam") h.press(at(), letter);
    assert.equal(at().dataset.tabId, "t1");
    assert.equal(h.press(at(), "Backspace"), true);
    assert.equal(h.run("typeaheadBuffer"), "oa");
    assert.equal(at().dataset.tabId, "t1", "the row stays");
    h.press(at(), "t");
    assert.equal(at().dataset.tabId, "t3", "the next letter searches for the corrected text");
    for (let i = 0; i < 6; i++) h.press(at(), "Backspace");
    await settle();
    assert.equal(closed(), 0, "also once no letter is left");
    h.run("typeaheadAt -= 1500; typeaheadBuffer = ''");
    h.press(at(), "Backspace");
    await settle();
    assert.equal(closed(), 0, "nor right after the text was forgotten");

    const closes = platform === "MacIntel";
    h.run("typeaheadAt -= 2000");
    h.press(at(), "Backspace");
    await settle();
    assert.equal(closed(), closes ? 1 : 0, "after a pause");
    h.press(at(), "o");
    h.press(at(), "ArrowUp");
    h.press(at(), "Backspace");
    await settle();
    assert.equal(closed(), closes ? 2 : 0, "after another key");
    h.press(at(), "o");
    h.press(at(), "Delete");
    await settle();
    assert.equal(closed(), closes ? 3 : 1, "Delete corrects nothing, so it closes at once");
  }
});

test("the tab menu hides its keys only when one of them wraps a label, whatever its total height (#92)", () => {
  const h = keyboard();
  const {menu} = openMenu(h, "t1");
  assert.equal(menu.dataset.hideKeys, undefined);
  // Without the keys the menu is narrower here, so another label gets taller as the one with the key gets shorter.
  const create = h.document.createElement;
  h.document.createElement = tag => {
    const element = create(tag);
    Object.defineProperty(element, "offsetHeight", {
      get: () => (element.textContent === (menu.dataset.hideKeys ? "Reload tab" : "Move tab to…") ? 44 : 26),
    });
    return element;
  };
  openMenu(h, "t1");
  assert.equal(menu.dataset.hideKeys, "true");
});

test("Mod+F focuses the sidebar search, also from a text field, but not behind a dialog (#92)", () => {
  for (const [platform, title, keys] of [
    ["Linux", "Press / or Ctrl+F to search", "/ Control+F"],
    ["MacIntel", "Press / or ⌘F to search", "/ Meta+F"],
  ]) {
    const h = keyboard({platform});
    assert.equal(h.document.getElementById("filter-key").title, title);
    assert.equal(h.filter.getAttribute("aria-keyshortcuts"), keys);
    assert.equal(h.pressMod(h.item("t1"), "f"), true);
    assert.equal(h.document.activeElement, h.filter);
    assert.equal(h.pressMod(h.filter, "f"), true);
    h.document.getElementById("note-dialog").showModal();
    assert.equal(h.pressMod(h.item("t1"), "f"), false);
  }
});

test("in the sidebar search, Enter opens the first match and Esc clears the text (#92)", async () => {
  const h = keyboard();
  const {filter} = h;
  assert.equal(h.press(filter, "Enter"), false);
  assert.equal(h.press(filter, "Escape"), false, "an empty field leaves Esc to Firefox");
  // The tree has not caught up with the text yet, and shows Tab 5 only as the parent of the match.
  filter.value = "tab 7";
  assert.equal(h.press(filter, "Enter", {isComposing: true}), false);
  assert.equal(h.press(filter, "Enter", {repeat: true}), true);
  assert.deepEqual(h.sent("tab.focus"), []);
  assert.equal(h.press(filter, "Enter"), true);
  await settle();
  assert.deepEqual(h.sent("tab.focus"), [{windowId: 7, tabId: "t7"}]);
  filter.value = "nothing like this";
  h.press(filter, "Enter");
  await settle();
  assert.equal(h.sent("tab.focus").length, 1);
  assert.equal(h.press(filter, "Escape", {isComposing: true}), false);
  assert.equal(h.press(filter, "Escape"), true);
  assert.equal(filter.value, "");
  assert.equal(h.document.activeElement, filter);
});

test("Backspace right after a letter typed with Option corrects it and closes no tab (#291)", async () => {
  const tabs = makeTabs(3).map((tab, index) => ({
    ...tab,
    parentId: null,
    title: ["Alpy", "Lublin", "Łódź"][index],
  }));
  const h = keyboard({platform: "MacIntel", tabs});
  const at = () => h.document.activeElement;
  h.item("t0").focus();
  assert.equal(h.press(at(), "ł", {altKey: true, code: "KeyL"}), true);
  assert.equal(at().dataset.tabId, "t2");
  h.press(at(), "ó", {altKey: true, code: "KeyO"});
  assert.equal(h.run("typeaheadBuffer"), "łó");
  h.press(at(), "Backspace");
  h.press(at(), "Backspace");
  await settle();
  assert.equal(h.run("typeaheadBuffer"), "");
  assert.deepEqual(h.sent("tab.close"), []);
});

test("the palette learns which rows can be seen, and whether there are any (#114)", () => {
  const {run, document} = sidebar();
  const tabs = makeTabs(2);
  Object.assign(tabs[1], {note: "Oaks", parentId: tabs[0].id});
  const seen = () => run(`[rowVisible("${tabs[1].id}"), noteShown("${tabs[1].id}"), hasVisibleTabs()].join()`);
  run(`renderTree(${JSON.stringify(tabs)}); toggleNote({id: "${tabs[1].id}"})`);
  assert.equal(seen(), "true,true,true");
  tabs[0].folded = true;
  run(`refreshTree(${JSON.stringify(tabs)})`);
  assert.equal(seen(), "false,false,true");
  document.getElementById("filter").value = "no such tab";
  run(`refreshTree(${JSON.stringify(tabs)})`);
  assert.equal(seen(), "false,false,false");
});

// A sidebar that records the rows the list scrolls to. `show` renders another current tab, as after a switch that
// Firefox reports.
function followed({tabs = makeTabs(10), groups = [], ...options} = {}) {
  const page = sidebar(options);
  const {run, tree, main, document} = page;
  const scrolled = [];
  const shownTabs = {tabs};
  Object.getPrototypeOf(main).scrollIntoView = function (how) {
    const {groupId, tabId} = this.parentNode.dataset;
    scrolled.push(groupId ?? tabId);
    assert.deepEqual(structuredClone(how), {block: "nearest"}, "the least scrolling, without an animation");
    main.scrollTop += 100;
  };
  const refresh = () => run(`refreshTree(${JSON.stringify(shownTabs.tabs)}, ${JSON.stringify(groups)})`);
  main.scrollTop = 0;
  document.getElementById("tab-menu").hidden = true;
  const makeCurrent = id => {
    shownTabs.tabs = shownTabs.tabs.map(tab => ({...tab, active: tab.id === id}));
  };
  const fire = (type, target, extra = {}) => {
    let prevented = false;
    const event = {type, target, detail: 1, timeStamp: page.stats.now, ...extra};
    event.preventDefault = event.stopPropagation = () => {
      prevented = true;
    };
    for (const item of page.windowListeners) if (item.type === type) item.listener(event);
    return !prevented;
  };
  refresh();
  const opened = scrolled.splice(0);
  return {
    ...page,
    opened,
    scrolled,
    fire,
    entry: id => treeItems(tree).find(item => id === (item.dataset.groupId ?? item.dataset.tabId)),
    makeCurrent,
    refresh,
    show(id) {
      makeCurrent(id);
      refresh();
    },
    async quiet() {
      await new Promise(resolve => setTimeout(resolve, 600));
    },
  };
}

test("the list scrolls to the tab that became current outside the sidebar, once (#343)", () => {
  const h = followed();
  h.show("t9");
  assert.deepEqual(h.scrolled, ["t9"]);
  h.refresh();
  h.refresh();
  assert.deepEqual(h.scrolled, ["t9"], "a later change of the tabs leaves the list where it is");
  h.show("t3");
  assert.deepEqual(h.scrolled, ["t9", "t3"]);
});

test("a current tab that is hidden scrolls to the row that holds it, and nothing unfolds (#343)", () => {
  const tabs = makeTabs(15);
  tabs[5].folded = true;
  const groups = [{id: 4, title: "Reading", color: "blue", collapsed: true, note: ""}];
  for (const index of [10, 11, 12, 13, 14]) tabs[index].groupId = 4;
  const h = followed({tabs, groups});
  h.show("t7");
  h.show("t12");
  assert.deepEqual(h.scrolled, ["t5", h.run(`groupRowId({id: 4})`)]);
  assert.equal(h.run(`rowVisible("t7") || rowVisible("t12")`), false);
  assert.equal(h.messages.filter(({method}) => /fold|group.update/.test(method)).length, 0);
});

test("a tab shown from the sidebar itself does not move the list (#343)", async () => {
  const h = followed({replies: {"tree.get": () => h.current()}});
  h.current = () => makeTabs(10).map(tab => ({...tab, active: tab.id === "t8"}));
  await settle();
  h.run("windowId = 7");
  // Firefox reports the switch while the click's action still runs.
  const running = h.run(`var release; action(() => new Promise(resolve => { release = resolve; }))`);
  h.show("t8");
  h.run("release()");
  await running;
  assert.deepEqual(h.scrolled, []);

  // A render that started for another change takes the place of the one after the action.
  h.current = () => makeTabs(10).map(tab => ({...tab, active: tab.id === "t2"}));
  await h.run(`Promise.all([action(async () => {}), Promise.resolve().then(() => Promise.resolve()).then(render)])`);
  assert.equal(h.run("currentId"), "t2");
  assert.deepEqual(h.scrolled, []);

  h.refresh();
  h.show("t9");
  assert.equal(h.scrolled.at(-1), "t9", "the next switch outside is followed again");
});

test("the list stays where it is while the user does something in it (#343)", () => {
  const states = {
    "a drag from this list": ["draggedTabId = 't1'", "draggedTabId = undefined"],
    "a drag from another window": ["dragPoint = {}", "dragPoint = undefined"],
    "a rename of the window": ["renaming = true", "renaming = false"],
    "an open menu": [`$("tab-menu").hidden = false`, `$("tab-menu").hidden = true`],
    "a dialog, as for a note or a name": [
      "document.querySelector = selector => selector === 'dialog[open]'",
      "document.querySelector = () => null",
    ],
  };
  for (const [name, [start, end]] of Object.entries(states)) {
    const h = followed();
    h.run(start);
    h.show("t9");
    assert.deepEqual(h.scrolled, [], name);
    h.run(end);
    h.show("t4");
    assert.deepEqual(h.scrolled, ["t4"], `after ${name}`);
  }
  const h = followed();
  h.document.getElementById("filter").value = "tab";
  h.run("renderTree(lastTree)");
  h.show("t9");
  assert.deepEqual(h.scrolled, [], "a search");
});

test("just after a key press, a click or a scroll the list waits, and another one keeps it there (#343)", async () => {
  const touches = {
    scroll(h) {
      h.main.scrollTop += 40;
      h.main.onscroll();
    },
    click(h) {
      const target = h.document.getElementById("tree");
      for (const {type, listener} of h.document.listeners) if (type === "pointerdown") listener({target});
    },
    "key press"(h) {
      const target = treeItems(h.tree)[0];
      h.tree.onkeydown({key: "ArrowDown", target, preventDefault() {}});
    },
  };
  await Promise.all(
    Object.entries(touches).map(async ([name, touch]) => {
      const once = followed();
      const again = followed();
      for (const h of [once, again]) {
        touch(h);
        h.scrolled.length = 0;
        h.show("t9");
        assert.deepEqual(h.scrolled, [], name);
      }
      touch(again);
      again.scrolled.length = 0;
      await once.quiet();
      assert.deepEqual(once.scrolled, ["t9"], `${name}, then quiet`);
      assert.deepEqual(again.scrolled, [], `${name}, then another`);
    }),
  );
});

test("the list's own scroll to the current tab does not count as the user's (#343)", () => {
  const h = followed();
  h.show("t9");
  h.main.onscroll();
  h.show("t3");
  assert.deepEqual(h.scrolled, ["t9", "t3"]);
});

test("the sidebar opens at the current tab, or at the row that holds it", () => {
  const tabs = makeTabs(15).map((tab, index) => ({...tab, active: index === 12, folded: index === 10}));
  const h = followed({tabs});
  assert.deepEqual(h.opened, ["t10"]);
  h.refresh();
  assert.deepEqual(h.scrolled, []);
});

test("the list stays where it is while several tabs are selected (#343)", () => {
  const h = followed();
  h.run(`selection.add("t1"); selection.add("t2")`);
  h.show("t9");
  assert.deepEqual(h.scrolled, []);
  h.run("selection.clear()");
  h.show("t4");
  assert.deepEqual(h.scrolled, ["t4"]);
});

test("moving the mouse in the list, or holding its button, counts as using it (#343)", async () => {
  const moving = followed();
  const still = followed();
  const outside = followed();
  const holding = followed();
  const target = moving.entry("t2");
  const move = (h, at, screenX) => h.fire("mousemove", at, {screenX, screenY: 5, clientX: 1, clientY: 1, buttons: 0});
  move(moving, target, 1);
  move(still, still.entry("t2"), 1);
  move(outside, outside.document.body, 1);
  holding.fire("mousedown", holding.entry("t2"));
  for (const h of [moving, still, outside, holding]) h.show("t9");
  move(moving, target, 2);
  // Rows that move under a mouse at rest.
  move(still, still.entry("t2"), 1);
  assert.deepEqual(outside.scrolled, ["t9"], "elsewhere in the sidebar it does not");
  await still.quiet();
  assert.deepEqual([moving.scrolled, still.scrolled, holding.scrolled], [[], ["t9"], []]);
  holding.fire("mouseup", holding.entry("t2"));
  holding.show("t3");
  assert.deepEqual(holding.scrolled, ["t3"]);
});

test("just after the list scrolled by itself, a press works only on what was under the mouse before (#343)", () => {
  const during = ["click", "auxclick", "contextmenu", "dragstart", "dblclick"];
  const pressed = (h, target) => [h.fire("mousedown", target), ...during.map(type => h.fire(type, target))];
  const h = followed();
  const aimed = h.entry("t2");
  const close = id => h.entry(id).querySelector(".close-tab");
  h.fire("mousemove", h.document.body, {screenX: 1, screenY: 1, clientX: 9, clientY: 9, buttons: 0});
  h.document.elementFromPoint = (x, y) => (x === 9 && y === 9 ? close("t2") : null);
  h.show("t9");
  h.stats.now += 590;
  const nothing = Array(6).fill(false);
  const all = Array(6).fill(true);
  assert.deepEqual(pressed(h, close("t7")), nothing, "another row's ×");
  assert.deepEqual(pressed(h, h.entry("t7").querySelector(".tab")), nothing, "another row");
  assert.deepEqual(pressed(h, h.main), nothing, "between the rows");
  assert.deepEqual(pressed(h, aimed.querySelector(".tab")), nothing, "another part of the same row");
  assert.deepEqual(pressed(h, close("t2")), all, "the button it pointed at");
  assert.deepEqual(pressed(h, h.document.body), all, "outside the list");

  // The press decides, also when its click comes later, and a key press starts afresh.
  assert.equal(h.fire("mousedown", close("t7")), false);
  h.stats.now += 20;
  assert.equal(h.fire("click", close("t7")), false);
  assert.equal(h.fire("click", close("t7"), {detail: 0}), true, "a click without the mouse");
  h.fire("keydown", h.entry("t7"));
  assert.equal(h.fire("contextmenu", h.entry("t7")), true, "the menu key");
  assert.deepEqual(pressed(h, close("t7")), all, "a later click");

  h.fire("mouseup", close("t7"));
  h.run("touchedAt = 0");
  h.main.scrollTop = 0;
  Object.getPrototypeOf(h.main).scrollIntoView = () => {};
  h.show("t3");
  assert.deepEqual(pressed(h, close("t7")), all, "the list did not have to scroll");
});

test("when the focused group or tab goes and the current tab is hidden, the row that holds it gets the focus", () => {
  const tabs = makeTabs(10).map(tab => ({...tab, active: tab.id === "t7", folded: tab.id === "t5"}));
  tabs.push({...makeTabs(1)[0], id: "g", active: false, groupId: 4});
  const h = followed({tabs, groups: [{id: 4, title: "Trip", color: "blue", collapsed: false, note: ""}]});
  h.run(`focusRow(groupRowId({id: 4}))`);
  h.run(`refreshTree(${JSON.stringify(tabs.slice(0, -1))}, [])`);
  assert.equal(h.run("focusedId"), "t5");
});
