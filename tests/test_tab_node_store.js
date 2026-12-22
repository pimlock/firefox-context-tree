"use strict";

// The tab node store (extension/tab-node-store.js): reads, writes, defaults and the
// per-tab cache, tested through its functions and through the background's events.

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {createFirefox, loadBackground, settle} = require("./helpers/firefox");

const node = (id, extra = {}) => ({
  id,
  parentId: null,
  folded: false,
  label: null,
  openedAt: null,
  lastUsedAt: null,
  note: "",
  ...extra,
});
const plain = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

function store(specs = [{url: "https://example.com/a", metadata: node("a")}]) {
  const firefox = createFirefox();
  const {windowId, tabIds} = firefox.openWindow(specs);
  const h = loadBackground(firefox, {files: ["tab-node-store.js"]});
  const read = async tabId =>
    plain(await h.call("readTabNode", {id: tabId, windowId: firefox.tabs.get(tabId).windowId}));
  return {firefox, h, windowId, tabIds, read};
}

test("a read is answered by Firefox once and then from the cache", async () => {
  const {
    firefox,
    tabIds: [id],
    read,
  } = store();
  assert.deepEqual(await read(id), node("a"));
  assert.equal(firefox.reads(), 1);
  assert.deepEqual(await read(id), node("a"));
  assert.equal(firefox.reads(), 1);
});

test("callers get copies, so changing a returned node does not change the cache", async () => {
  const {
    h,
    tabIds: [id],
    read,
  } = store();
  await read(id);
  h.sandbox.tabId = id;
  await h.run("readTabNode({id: tabId}).then(value => { value.note = 'changed'; })");
  assert.equal((await read(id)).note, "");
});

test("a tab with no stored node is asked again on the next read", async () => {
  const {
    firefox,
    tabIds: [id],
    read,
  } = store([{url: "https://example.com/new"}]);
  assert.equal(await read(id), undefined);
  assert.equal(await read(id), undefined);
  assert.equal(firefox.reads(), 2);
});

test("a write stores defaults for missing fields and is read back without asking Firefox", async () => {
  const {
    firefox,
    h,
    tabIds: [id],
    read,
  } = store([{url: "https://example.com/new"}]);
  await h.call("writeTabNode", id, {id: "n", parentId: "p", folded: true, extra: "dropped"});
  const expected = {id: "n", parentId: "p", folded: true, label: null, openedAt: null, lastUsedAt: null, note: ""};
  assert.deepEqual(firefox.tabs.get(id).metadata, expected);
  assert.deepEqual(await read(id), expected);
  assert.equal(firefox.reads(), 0);
});

test("a failed write throws and leaves the cache answering with what Firefox still stores", async () => {
  const {
    firefox,
    h,
    tabIds: [id],
    read,
  } = store();
  await read(id);
  firefox.fault.setTabValue = () => true;
  await assert.rejects(h.call("writeTabNode", id, node("a", {note: "lost"})), /Simulated setTabValue failure/);
  assert.equal(firefox.tabs.get(id).metadata.note, "");
  assert.equal((await read(id)).note, "");
  assert.equal(firefox.reads(), 2, "the failed write must drop the cached entry");
});

test("a read that Firefox answers after a write does not overwrite the written value", async () => {
  const {
    firefox,
    h,
    tabIds: [id],
    read,
  } = store();
  const getTabValue = firefox.browser.sessions.getTabValue;
  let release;
  const gate = new Promise(resolve => {
    release = resolve;
  });
  firefox.browser.sessions.getTabValue = async (...args) => {
    const value = await getTabValue(...args);
    await gate;
    return value;
  };
  const stale = read(id);
  await settle();
  await h.call("writeTabNode", id, node("a", {note: "new"}));
  release();
  assert.equal((await stale).note, "");
  firefox.browser.sessions.getTabValue = getTabValue;
  assert.equal((await read(id)).note, "new");
});

test("removing a tab, or closing its window, forgets its cached node", async () => {
  const firefox = createFirefox();
  const {
    windowId,
    tabIds: [id],
  } = firefox.openWindow([{url: "https://example.com/a", metadata: node("a")}]);
  const h = loadBackground(firefox);
  await h.idle();
  const read = async () => plain(await h.call("readTabNode", {id, windowId}));
  const events = [
    () => firefox.events.tabs.onRemoved.fire(id, {windowId, isWindowClosing: false}),
    () => firefox.events.windows.onRemoved.fire(windowId),
  ];
  for (const [index, fire] of events.entries()) {
    const note = `changed outside the store ${index}`;
    firefox.tabs.get(id).metadata = node("a", {note});
    const before = firefox.reads();
    await read();
    assert.equal(firefox.reads(), before, "still cached before the event");
    fire();
    assert.equal((await read()).note, note);
    assert.equal(firefox.reads(), before + 1);
  }
});

// Moves a tab out to a new window as Firefox does. It reports the tab in the new window at once, but the tab's session
// value follows only when the window has painted: until then Firefox answers as if none were stored, and then the old
// value replaces whatever was written meanwhile. finish() is that later moment.
async function moveToNewWindow(firefox, id) {
  const tab = firefox.tabs.get(id);
  const oldWindowId = tab.windowId;
  const {metadata} = tab;
  const {windowId} = firefox.openWindow();
  firefox.events.tabs.onDetached.fire(id, {oldWindowId, oldPosition: tab.index});
  delete tab.metadata;
  Object.assign(tab, {windowId, index: 0});
  firefox.events.tabs.onAttached.fire(id, {newWindowId: windowId, newPosition: 0});
  return {
    windowId,
    finish: () => {
      tab.metadata = metadata;
    },
  };
}

test("a tab that moves to a new window keeps its ID, name, note, parent and age", async () => {
  const firefox = createFirefox();
  const moving = node("b", {parentId: "a", label: "Name", note: "Note", openedAt: 5, lastUsedAt: 6});
  const {
    windowId: home,
    tabIds: [, id],
  } = firefox.openWindow([
    {url: "https://example.com/a", metadata: node("a")},
    {url: "https://example.com/b", metadata: moving},
  ]);
  const h = loadBackground(firefox);
  await h.idle();
  const stored = async windowId => {
    const {result} = await h.request("tree.get", {windowId});
    const {id: nodeId, label, note, openedAt, lastUsedAt} = result.find(tab => tab.tabId === id);
    return {id: nodeId, label, note, openedAt, lastUsedAt};
  };
  const expected = {id: "b", label: "Name", note: "Note", openedAt: 5, lastUsedAt: 6};

  const {windowId, finish} = await moveToNewWindow(firefox, id);
  assert.deepEqual(await stored(windowId), expected, "while Firefox has no value for the tab");
  finish();
  await h.idle();
  assert.deepEqual(await stored(windowId), expected);

  await firefox.browser.tabs.move(id, {windowId: home, index: 1});
  firefox.events.windows.onRemoved.fire(windowId);
  assert.deepEqual(await stored(home), expected);
  await h.request("tab.fold", {windowId: home, tabId: "b", folded: true});
  assert.deepEqual(plain(firefox.tabs.get(id).metadata), {...moving, folded: true}, "Firefox stores it all too");
});

test("a new tab and a duplicate still get their own IDs, also after moving to a new window", async () => {
  const firefox = createFirefox();
  const {
    windowId: home,
    tabIds: [original],
  } = firefox.openWindow([{url: "https://example.com/a", active: true, metadata: node("a", {label: "Name"})}]);
  const h = loadBackground(firefox);
  await h.idle();
  const copy = await firefox.browser.tabs.duplicate(original);
  const fresh = await firefox.browser.tabs.create({windowId: home, url: "https://example.com/new"});
  const tree = (await h.request("tree.get", {windowId: home})).result;
  const ids = new Map(tree.map(tab => [tab.tabId, tab.id]));
  assert.equal(ids.get(original), "a");
  assert.equal(new Set(ids.values()).size, 3);

  for (const tab of [copy, fresh]) {
    const {windowId, finish} = await moveToNewWindow(firefox, tab.id);
    assert.equal((await h.request("tree.get", {windowId})).result[0].id, ids.get(tab.id));
    finish();
    assert.equal((await h.request("tree.get", {windowId})).result[0].id, ids.get(tab.id));
  }
});

test("regression: once the cache is warm, a sidebar refresh does not call getTabValue per tab", async () => {
  const firefox = createFirefox();
  const specs = Array.from({length: 50}, (_, i) => ({url: `https://example.com/${i}`, metadata: node(`t${i}`)}));
  const {windowId} = firefox.openWindow(specs);
  const h = loadBackground(firefox);
  await h.idle();
  assert.equal(firefox.reads(), 50, "background start fills the cache once");
  for (let i = 0; i < 3; i++) {
    const reply = await h.request("tree.get", {windowId, appearance: true});
    assert.equal(reply.ok, true, reply.error);
    assert.equal(reply.result.length, 50);
  }
  assert.equal(firefox.reads(), 50, "three refreshes made no getTabValue calls");
});

test("a failed fold through the API leaves the next refresh showing the stored state", async () => {
  const firefox = createFirefox();
  const {windowId} = firefox.openWindow([{url: "https://example.com/a", metadata: node("a")}]);
  const h = loadBackground(firefox);
  await h.idle();
  firefox.fault.setTabValue = () => true;
  assert.equal((await h.request("tab.fold", {windowId, tabId: "a", folded: true})).ok, false);
  firefox.fault.setTabValue = null;
  const [row] = (await h.request("tree.get", {windowId})).result;
  assert.equal(row.folded, false);
});

test("only the tab node store calls the sessions tab value API", () => {
  const {readdirSync} = require("node:fs");
  const {source} = require("./helpers/firefox");
  const bypassing = readdirSync(require("node:path").join(__dirname, "..", "extension"))
    .filter(file => file.endsWith(".js") && file !== "tab-node-store.js")
    .filter(file => /sessions\.(get|set|remove)TabValue/.test(source(file)));
  assert.deepEqual(bypassing, []);
});

test("a tree refresh retries when a tab closes while its node is being read", async () => {
  const firefox = createFirefox();
  const {
    windowId,
    tabIds: [, closing],
  } = firefox.openWindow([{url: "https://example.com/a", metadata: node("a")}, {url: "https://example.com/b"}]);
  const h = loadBackground(firefox);
  await h.idle();
  h.call("forgetTabNode", closing);
  const getTabValue = firefox.browser.sessions.getTabValue;
  firefox.browser.sessions.getTabValue = async (tabId, ...rest) => {
    if (tabId === closing) {
      await firefox.browser.tabs.remove(closing);
      throw new Error(`Invalid tab ID: ${tabId}`);
    }
    return getTabValue(tabId, ...rest);
  };
  const tree = plain(await h.call("windowTree", windowId));
  assert.deepEqual(
    tree.map(tab => tab.id),
    ["a"],
  );
});

// Firefox fires tabs.onRemoved when a tab starts closing, but tabs.query can still list it
// for a moment while its session value already answers "Invalid tab ID".
function closingTabFirefox() {
  const firefox = createFirefox();
  const {
    windowId,
    tabIds: [, closing],
  } = firefox.openWindow([
    {url: "https://example.com/a", metadata: node("a")},
    {url: "https://example.com/b", metadata: node("b")},
  ]);
  const getTabValue = firefox.browser.sessions.getTabValue;
  firefox.browser.sessions.getTabValue = async (tabId, ...rest) => {
    if (tabId === closing) throw new Error(`Invalid tab ID: ${tabId}`);
    return getTabValue(tabId, ...rest);
  };
  const setTabValue = firefox.browser.sessions.setTabValue;
  firefox.browser.sessions.setTabValue = async (tabId, ...rest) => {
    if (tabId === closing) throw new Error(`Invalid tab ID: ${tabId}`);
    return setTabValue(tabId, ...rest);
  };
  return {firefox, windowId, closing};
}

test("a tree refresh leaves out a removed tab that tabs.query still lists", async () => {
  const {firefox, windowId, closing} = closingTabFirefox();
  const h = loadBackground(firefox);
  await h.idle();
  firefox.events.tabs.onRemoved.fire(closing, {windowId, isWindowClosing: false});
  const {ok, result} = await h.request("tree.get", {windowId});
  assert.equal(ok, true);
  assert.deepEqual(
    result.map(tab => tab.id),
    ["a"],
  );
});

test("a tree refresh leaves out a closing tab before its removal event arrives", async () => {
  const {firefox, windowId} = closingTabFirefox();
  const h = loadBackground(firefox);
  await h.idle();
  const {ok, result} = await h.request("tree.get", {windowId});
  assert.equal(ok, true);
  assert.deepEqual(
    result.map(tab => tab.id),
    ["a"],
  );
});
