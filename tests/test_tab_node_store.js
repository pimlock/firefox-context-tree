"use strict";

// The tab node store (extension/tab-node-store.js): reads, writes, defaults and the
// per-tab cache, tested through its functions and through the background's events.

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {createClock, createFirefox, loadBackground, settle} = require("./helpers/firefox");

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

// Moves a tab to another window as Firefox does. In a new window, it reports the tab at once and lists it in both
// windows, until the new window has painted: finish() is that later moment. Until then the tab's session value reads as
// if none were stored. Then the old value replaces whatever was written meanwhile or, for an unloaded tab, is lost.
// In a window that was already open, all of that happens at once.
function moveToWindow(firefox, id, {windowId = firefox.openWindow().windowId, unloaded = false, open = false} = {}) {
  const tab = firefox.tabs.get(id);
  const {metadata, windowId: oldWindowId} = tab;
  const {query} = firefox.browser.tabs;
  const finish = () => {
    if (unloaded) delete tab.metadata;
    else tab.metadata = metadata;
    firefox.browser.tabs.query = query;
  };
  delete tab.metadata;
  Object.assign(tab, {windowId, index: 0});
  if (open) finish();
  else {
    firefox.browser.tabs.query = async (filter = {}) => {
      const tabs = await query(filter);
      return filter.windowId === oldWindowId ? [...tabs, structuredClone(tab)] : tabs;
    };
  }
  firefox.events.tabs.onDetached.fire(id, {oldWindowId, oldPosition: tab.index});
  firefox.events.tabs.onAttached.fire(id, {newWindowId: windowId, newPosition: 0});
  return {windowId, finish};
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// Waits until the store has written a moved tab's value again.
async function movesStored(h) {
  for (let waited = 0; h.run("storingMovedTabs"); waited += 5) {
    assert.ok(waited < 2000, "the store still waits for a move to end");
    await wait(5);
  }
  await h.idle();
}

const moving = node("b", {parentId: "a", label: "Name", note: "Note", openedAt: 5, lastUsedAt: 6});

async function movingTab() {
  const firefox = createFirefox();
  const {
    windowId: home,
    tabIds: [, id],
  } = firefox.openWindow([
    {url: "https://example.com/a", metadata: node("a")},
    {url: "https://example.com/b", metadata: moving},
  ]);
  const h = loadBackground(firefox);
  await h.idle();
  const shown = async windowId => {
    const {result} = await h.request("tree.get", {windowId});
    const {id: nodeId, label, note, openedAt, lastUsedAt} = result.find(tab => tab.tabId === id);
    return {id: nodeId, label, note, openedAt, lastUsedAt};
  };
  return {firefox, h, home, id, shown, stored: () => plain(firefox.tabs.get(id).metadata)};
}

for (const unloaded of [false, true]) {
  for (const open of [false, true]) {
    const name = `${unloaded ? "an unloaded" : "a loaded"} tab that moves to ${open ? "an open" : "a new"} window`;
    test(`${name} and back keeps its ID, name, note, parent and age, also in Firefox`, async () => {
      const {firefox, h, home, id, shown, stored} = await movingTab();
      const expected = {id: "b", label: "Name", note: "Note", openedAt: 5, lastUsedAt: 6};
      const {windowId, finish} = moveToWindow(firefox, id, {unloaded, open});
      assert.deepEqual(await shown(windowId), expected);
      if (!open) finish();
      await movesStored(h);
      assert.deepEqual(await shown(windowId), expected);
      assert.deepEqual(stored(), moving);

      moveToWindow(firefox, id, {windowId: home, unloaded, open: true});
      firefox.events.windows.onRemoved.fire(windowId);
      await movesStored(h);
      assert.deepEqual(await shown(home), expected);
      assert.deepEqual(stored(), moving);
    });
  }
}

test("a tab moved again before its value is stored keeps it", async () => {
  const {firefox, h, home, id, stored} = await movingTab();
  const first = moveToWindow(firefox, id, {unloaded: true});
  first.finish();
  const back = moveToWindow(firefox, id, {windowId: home, unloaded: true});
  await settle();
  const again = moveToWindow(firefox, id, {windowId: first.windowId, unloaded: true});
  again.finish();
  back.finish();
  await movesStored(h);
  assert.deepEqual(stored(), moving);
});

test("a note written while the tab moves replaces the value Firefox carries over", async () => {
  const {firefox, h, id, stored} = await movingTab();
  const {windowId, finish} = moveToWindow(firefox, id);
  const reply = await h.request("tab.note.set", {windowId, tabId: "b", note: "Newer"});
  assert.equal(reply.ok, true, reply.error);
  finish();
  await movesStored(h);
  assert.equal(stored().note, "Newer");
});

test("a note whose write is still under way when the move ends is not lost", async () => {
  const {firefox, h, id, stored} = await movingTab();
  const {windowId, finish} = moveToWindow(firefox, id);
  const {setTabValue} = firefox.browser.sessions;
  const written = Promise.withResolvers();
  const answer = Promise.withResolvers();
  // Firefox stores the note at once and answers late. The old value replaces the note in between.
  firefox.browser.sessions.setTabValue = async (...args) => {
    firefox.browser.sessions.setTabValue = setTabValue;
    await setTabValue(...args);
    written.resolve();
    await answer.promise;
  };
  const edit = h.request("tab.note.set", {windowId, tabId: "b", note: "Newer"});
  await written.promise;
  finish();
  assert.equal(stored().note, "Note");
  // The store sees that the move is over while the note still waits for its answer.
  for (let waited = 0; h.run("movedTabs.size") && waited < 2000; waited += 5) await wait(5);
  assert.equal(h.run("movedTabs.size"), 0);
  await settle();
  answer.resolve();
  assert.equal((await edit).ok, true);
  await movesStored(h);
  assert.equal(stored().note, "Newer");
});

test("a tab that moves again while Firefox answers about its first move waits for the second one", async () => {
  const {firefox, h, home, id, stored} = await movingTab();
  const {query} = firefox.browser.tabs;
  const answer = Promise.withResolvers();
  firefox.browser.tabs.query = async filter => {
    const tabs = await query(filter);
    if (filter?.windowId === home) await answer.promise;
    return tabs;
  };
  moveToWindow(firefox, id, {unloaded: true, open: true});
  const second = moveToWindow(firefox, id, {unloaded: true});
  answer.resolve();
  // Longer than the store waits between two questions.
  await wait(120);
  assert.equal(stored(), undefined, "nothing is written while the tab still moves");
  second.finish();
  await movesStored(h);
  assert.deepEqual(stored(), moving);
});

test("a tab keeps its value when the window it left closes at once", async () => {
  const {firefox, h, home, id, stored} = await movingTab();
  moveToWindow(firefox, id, {unloaded: true, open: true});
  firefox.events.windows.onRemoved.fire(home);
  await movesStored(h);
  assert.deepEqual(stored(), moving);
});

test("a move that Firefox never ends is given up after 10 seconds, and the value is stored", async t => {
  const {firefox, h, id, stored} = await movingTab();
  const {finish} = moveToWindow(firefox, id, {unloaded: true});
  // Without the limit, the store would ask forever, and this test would never end.
  t.after(finish);
  firefox.clock.advance(10000);
  await wait(120);
  assert.equal(stored(), undefined);
  assert.equal(h.run("storingMovedTabs"), true);
  firefox.clock.advance(1);
  await movesStored(h);
  assert.deepEqual(stored(), moving);
});

test("a tab closed while it moves is not written again", async () => {
  const {firefox, h, id} = await movingTab();
  moveToWindow(firefox, id, {unloaded: true});
  const writes = firefox.writes();
  await firefox.browser.tabs.remove(id);
  await movesStored(h);
  assert.equal(firefox.writes(), writes);
});

test("many tabs that move together ask Firefox for its tabs a few times, not once per tab", async () => {
  const firefox = createFirefox();
  const {tabIds} = firefox.openWindow(
    Array.from({length: 200}, (_, i) => ({url: `https://example.com/${i}`, metadata: node(`t${i}`)})),
  );
  const {windowId} = firefox.openWindow();
  const h = loadBackground(firefox);
  await h.idle();
  const {query} = firefox.browser.tabs;
  let queries = 0;
  firefox.browser.tabs.query = filter => {
    queries++;
    return query(filter);
  };
  for (const id of tabIds) moveToWindow(firefox, id, {windowId, unloaded: true, open: true});
  await movesStored(h);
  assert.deepEqual(
    plain(tabIds.map(id => firefox.tabs.get(id).metadata.id)),
    tabIds.map((_, i) => `t${i}`),
  );
  assert.ok(queries <= 5, `${queries} queries`);
});

test("an unloaded tab is read when it opens, so it keeps its value when it moves", async () => {
  const firefox = createFirefox();
  const h = loadBackground(firefox);
  await h.idle();
  const {
    windowId: home,
    tabIds: [id],
  } = firefox.openWindow([{url: "https://example.com/b", discarded: true, metadata: moving}]);
  firefox.events.tabs.onCreated.fire(structuredClone({...firefox.tabs.get(id), windowId: home}));
  await h.idle();
  moveToWindow(firefox, id, {unloaded: true}).finish();
  await movesStored(h);
  assert.deepEqual(plain(firefox.tabs.get(id).metadata), moving);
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
    const {windowId, finish} = moveToWindow(firefox, tab.id);
    assert.equal((await h.request("tree.get", {windowId})).result[0].id, ids.get(tab.id));
    finish();
    assert.equal((await h.request("tree.get", {windowId})).result[0].id, ids.get(tab.id));
  }
});

const COPY_LOOKS = {url: "about:blank", status: "loading"};

// Duplicates the tab as Firefox does, which copies the stored value, and reports the copy.
async function duplicated(firefox, id, options = {active: false}) {
  const copy = await firefox.browser.tabs.duplicate(id, options);
  firefox.events.tabs.onCreated.fire({...structuredClone(copy), ...COPY_LOOKS});
  return copy.id;
}

function sourceTab(clock) {
  const firefox = createFirefox({clock});
  const {
    windowId,
    tabIds: [id],
  } = firefox.openWindow([
    {
      url: "https://example.com/a",
      metadata: node("a", {label: "Name", note: "Note", folded: true, openedAt: 1000, lastUsedAt: 2000}),
    },
    {url: "https://example.com/b", active: true, metadata: node("b", {parentId: "a", openedAt: 1000})},
  ]);
  return {firefox, windowId, id, h: loadBackground(firefox)};
}

test("a copy that moves to another window at once has its own ID, name and note (#280)", async () => {
  for (let i = 0; i < 50; i++) {
    const {firefox, id, h} = sourceTab(createClock(5000));
    await h.idle();
    const copyId = await duplicated(firefox, id);
    const {windowId, finish} = moveToWindow(firefox, copyId);
    await h.idle();
    finish();
    await movesStored(h);
    const [source, copy] = [id, copyId].map(tabId => plain(firefox.tabs.get(tabId).metadata));
    assert.equal(source.id, "a");
    assert.notEqual(copy.id, "a");
    assert.deepEqual([copy.label, copy.note], ["Name", "Note"]);
    const [shown] = (await h.request("tree.get", {windowId})).result;
    assert.equal(shown.id, copy.id);
  }
});

test("a copy that Firefox reports only while it moves keeps the name and note it was made with (#280)", async () => {
  const {firefox, id, h} = sourceTab(createClock(5000));
  await h.idle();
  const copy = await firefox.browser.tabs.duplicate(id, {active: false});
  const {finish} = moveToWindow(firefox, copy.id);
  firefox.events.tabs.onCreated.fire({...structuredClone(copy), ...COPY_LOOKS});
  await wait(120);
  finish();
  await movesStored(h);
  const stored = plain(firefox.tabs.get(copy.id).metadata);
  assert.notEqual(stored.id, "a");
  assert.deepEqual([stored.label, stored.note, stored.openedAt], ["Name", "Note", 5000]);
});

test("a copy that has no value yet when Firefox reports it keeps the name and note it was made with", async () => {
  const {firefox, windowId, id, h} = sourceTab(createClock(5000));
  await h.idle();
  const {getTabValue} = firefox.browser.sessions;
  let asked = 0;
  const copy = await firefox.browser.tabs.duplicate(id, {active: false});
  firefox.browser.sessions.getTabValue = async (tabId, key) => {
    return tabId === copy.id && asked++ < 3 ? undefined : getTabValue(tabId, key);
  };
  firefox.events.tabs.onCreated.fire({...structuredClone(copy), ...COPY_LOOKS});
  const {result} = await h.request("tree.get", {windowId});
  await h.idle();
  const {label, note, openedAt, id: ownId} = result.find(tab => tab.tabId === copy.id);
  assert.deepEqual([label, note, openedAt], ["Name", "Note", 5000]);
  assert.notEqual(ownId, "a");
  assert.equal(firefox.tabs.get(copy.id).metadata.id, ownId);
});

// Firefox gives a copy the other tab's value only once that tab's page has answered, which takes as long as the page is
// busy. Then it reports the copy's title and address.
async function lateCopy(firefox, id, h, meanwhile = async () => {}) {
  const copy = await firefox.browser.tabs.duplicate(id, {active: false});
  const item = firefox.tabs.get(copy.id);
  const {url} = item;
  const value = structuredClone(item.metadata);
  delete item.metadata;
  Object.assign(item, COPY_LOOKS);
  firefox.events.tabs.onCreated.fire(structuredClone(item));
  const report = changes => firefox.events.tabs.onUpdated.fire(copy.id, changes, structuredClone(item));
  await h.idle();
  await wait(5);
  // The empty page that a new tab starts with can be complete before.
  item.status = "complete";
  report({status: "complete"});
  await h.idle();
  item.status = "loading";
  await meanwhile(copy.id);
  return {
    id: copy.id,
    arrives: (beforeReport = () => {}) => {
      item.metadata = value;
      beforeReport();
      report({title: item.title});
    },
    loads: async () => {
      Object.assign(item, {url, status: "complete"});
      report({url, status: "loading"});
      report({status: "complete"});
      await h.idle();
      await wait(5);
      await h.idle();
    },
  };
}

for (const move of [null, "before Firefox reports the title", "right after it", "after the page has loaded"]) {
  test(`a copy of a busy page keeps the name and note it was made with${move ? `, when it moves ${move}` : ""} (#440)`, async () => {
    for (const read of ["nothing", "the tree", "a view", "the tree and a view"]) {
      const {firefox, windowId, id, h} = sourceTab(createClock(5000));
      await firefox.browser.windows.update(windowId, {focused: true});
      await h.idle();
      let shownId;
      const copy = await lateCopy(firefox, id, h, async copyId => {
        if (read.includes("tree")) {
          shownId = (await h.request("tree.get", {windowId})).result.find(tab => tab.tabId === copyId).id;
        }
        if (read.includes("view")) {
          await firefox.browser.tabs.update(copyId, {active: true});
          firefox.events.tabs.onActivated.fire({windowId, tabId: copyId, previousTabId: id});
          await h.idle();
        }
      });
      let moved;
      copy.arrives(() => {
        if (move === "before Firefox reports the title") moved = moveToWindow(firefox, copy.id);
      });
      if (move === "right after it") moved = moveToWindow(firefox, copy.id);
      await copy.loads();
      if (move === "after the page has loaded") moved = moveToWindow(firefox, copy.id);
      if (moved) {
        await wait(20);
        moved.finish();
        await movesStored(h);
        await wait(5);
        await h.idle();
      }
      const stored = plain(firefox.tabs.get(copy.id).metadata);
      const [shown] = (await h.request("tree.get", {windowId: moved?.windowId ?? windowId})).result.filter(
        tab => tab.tabId === copy.id,
      );
      for (const {label, note, openedAt} of [stored, shown]) {
        assert.deepEqual([label, note, openedAt], ["Name", "Note", 5000], read);
      }
      assert.notEqual(stored.id, "a", read);
      assert.equal(stored.id, shown.id, read);
      if (shownId) assert.equal(stored.id, shownId, "the ID that was shown first stays");
      assert.equal(firefox.tabs.get(id).metadata.id, "a", read);
    }
  });
}

// Keeps every change waiting, as a long command does. Returns the function that ends it.
function holdQueue(h) {
  h.run("var endHold; void serialize(() => new Promise(resolve => { endHold = resolve; }))");
  return async () => {
    h.run("endHold()");
    await h.idle();
    await wait(5);
    await h.idle();
  };
}

for (const how of ["moves to another window", "closes and comes back"]) {
  test(`a copy has its own ID when the original ${how} before Firefox answers about the copy (#444)`, async () => {
    const {firefox, id, h} = sourceTab(createClock(5000));
    const {windowId: other} = firefox.openWindow([{url: "https://example.com/c", active: true, metadata: node("c")}]);
    await h.idle();
    const release = holdQueue(h);
    const {getTabValue} = firefox.browser.sessions;
    const copy = await firefox.browser.tabs.duplicate(id, {active: false});
    let originalId = id;
    let asked = 0;
    firefox.browser.sessions.getTabValue = async (tabId, key) => {
      if (tabId === copy.id && ++asked === 1) {
        if (how.startsWith("moves")) await firefox.browser.tabs.move(id, {windowId: other, index: -1});
        else await firefox.browser.tabs.remove(id);
      }
      return getTabValue(tabId, key);
    };
    firefox.events.tabs.onCreated.fire({...structuredClone(copy), ...COPY_LOOKS});
    await wait(5);
    if (how.startsWith("closes")) {
      const {tab} = await firefox.browser.sessions.restore(firefox.recentlyClosed[0].tab.sessionId);
      originalId = tab.id;
    }
    await wait(5);
    await release();
    const {id: ownId, label, note} = plain(firefox.tabs.get(copy.id).metadata);
    assert.equal(plain(firefox.tabs.get(originalId).metadata).id, "a");
    assert.notEqual(ownId, "a");
    assert.deepEqual([label, note], ["Name", "Note"]);
  });
}

test("a copy of a busy page that closes during a long command comes back as itself (#445)", async () => {
  const {firefox, windowId, id, h} = sourceTab(createClock(5000));
  const {windowId: other} = firefox.openWindow([{url: "https://example.com/c", active: true, metadata: node("c")}]);
  await h.idle();
  let shownId;
  const copy = await lateCopy(firefox, id, h, async copyId => {
    shownId = (await h.request("tree.get", {windowId})).result.find(tab => tab.tabId === copyId).id;
  });
  const release = holdQueue(h);
  copy.arrives();
  await wait(5);
  await firefox.browser.tabs.move(id, {windowId: other, index: -1});
  await firefox.browser.tabs.remove(copy.id);
  const {tab} = await firefox.browser.sessions.restore(firefox.recentlyClosed[0].tab.sessionId);
  await wait(5);
  await release();
  assert.equal(plain(firefox.tabs.get(id).metadata).id, "a");
  assert.equal(plain(firefox.tabs.get(tab.id).metadata).id, shownId);
});

test("a copy of a tab that was just copied itself has its own ID, also during a long command (#445)", async () => {
  const {firefox, id, h} = sourceTab(createClock(5000));
  await h.idle();
  const release = holdQueue(h);
  const first = await duplicated(firefox, id);
  await wait(5);
  const second = await duplicated(firefox, first);
  await wait(5);
  // The copies are apart by the time their turns come.
  const {finish} = moveToWindow(firefox, first);
  await wait(5);
  finish();
  await release();
  await movesStored(h);
  const ids = [id, first, second].map(tabId => plain(firefox.tabs.get(tabId).metadata).id);
  assert.equal(ids[0], "a");
  assert.equal(new Set(ids).size, 3);
});

test("what the user or Context Tree gives a copy before Firefox does stays (#440)", async () => {
  const {firefox, windowId, id, h} = sourceTab(createClock(5000));
  await h.idle();
  const copy = await lateCopy(firefox, id, h, async copyId => {
    const {result} = await h.request("tree.get", {windowId});
    const {id: tabId} = result.find(tab => tab.tabId === copyId);
    assert.equal((await h.request("tab.note.set", {windowId, tabId, note: "Mine"})).ok, true);
  });
  copy.arrives();
  await copy.loads();
  const {label, note} = plain(firefox.tabs.get(copy.id).metadata);
  assert.deepEqual([label, note], ["Name", "Mine"]);
});

test("a new tab that is no copy is stored once its page has an address, and when it takes too long (#440)", async () => {
  for (const isSlow of [false, true]) {
    const timers = [];
    const firefox = createFirefox({clock: createClock(5000)});
    const {windowId} = firefox.openWindow([{url: "https://example.com/a", active: true, metadata: node("a")}]);
    const setOwn = (run, ms) => (ms >= 5000 ? timers.push(run) : setTimeout(run, ms));
    const h = loadBackground(firefox, {globals: {setTimeout: setOwn}});
    await h.idle();
    const created = await firefox.browser.tabs.create({windowId, ...COPY_LOOKS});
    const item = firefox.tabs.get(created.id);
    firefox.events.tabs.onCreated.fire(structuredClone(item));
    const tab = (await h.request("tree.get", {windowId})).result.find(({tabId}) => tabId === created.id);
    await h.request("tab.note.set", {windowId, tabId: tab.id, note: "Mine"});
    if (isSlow) for (const run of timers.splice(0)) run();
    else {
      item.url = "https://example.com/new";
      firefox.events.tabs.onUpdated.fire(created.id, {url: item.url}, structuredClone(item));
    }
    await wait(5);
    await h.idle();
    const {id, note} = plain(item.metadata);
    assert.deepEqual([id, note], [tab.id, "Mine"]);
  }
});

test("a copy made by Firefox was opened when it was made, and has not been viewed (#318)", async () => {
  // The sidebar can read the tree before the copy's own turn comes.
  for (const isRead of [false, true]) {
    const clock = createClock(5000);
    const {firefox, windowId, id, h} = sourceTab(clock);
    await h.idle();
    clock.advance(1000);
    if (isRead) void h.request("tree.get", {windowId});
    const copyId = await duplicated(firefox, id);
    await h.idle();
    const {id: ownId, ...copy} = plain(firefox.tabs.get(copyId).metadata);
    assert.notEqual(ownId, "a");
    assert.deepEqual(copy, {
      parentId: null,
      folded: false,
      label: "Name",
      openedAt: 6000,
      lastUsedAt: null,
      note: "Note",
    });
    const source = plain(firefox.tabs.get(id).metadata);
    assert.deepEqual([source.id, source.openedAt, source.lastUsedAt, source.folded], ["a", 1000, 2000, true]);
  }
});

test("tabs that Firefox restores keep their IDs and times, also when the same tabs are open in another window", async () => {
  const {firefox, h} = sourceTab(createClock(5000));
  await h.idle();
  const values = [node("a", {openedAt: 1000, lastUsedAt: 2000}), node("b", {openedAt: 1000, lastUsedAt: 1500})];
  // Also two that already had one ID when their window closed: the second gets its own, and both keep their times.
  const twins = [node("c", {openedAt: 1000, lastUsedAt: 2000}), node("c", {openedAt: 1100, lastUsedAt: 2100})];
  const {tabIds} = firefox.openWindow(
    [...values, ...twins].map(metadata => ({url: `https://example.com/${metadata.id}`, metadata})),
  );
  for (const id of tabIds) firefox.events.tabs.onCreated.fire(structuredClone(firefox.tabs.get(id)));
  await h.idle();
  await h.request("tree.get", {windowId: firefox.tabs.get(tabIds[0]).windowId});
  const stored = tabIds.map(id => plain(firefox.tabs.get(id).metadata));
  assert.deepEqual(
    stored.map(({openedAt, lastUsedAt}) => [openedAt, lastUsedAt]),
    [
      [1000, 2000],
      [1000, 1500],
      [1000, 2000],
      [1100, 2100],
    ],
  );
  assert.deepEqual(
    stored.slice(0, 3).map(({id}) => id),
    ["a", "b", "c"],
  );
  assert.notEqual(stored[3].id, "c");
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
