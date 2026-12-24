"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {createFirefox, loadBackground, tab} = require("./helpers/firefox");

const SLOW = {url: "about:blank", status: "loading", title: "slow.example/report"};

function setup(tabs, extra = {}) {
  const contexts = {home: {id: "home", name: "Home", tabs}, ...extra};
  const firefox = createFirefox({contexts, live: ["home"]});
  // The wait for an address takes no time here.
  let waits = 0;
  const waited = [];
  const globals = {
    setTimeout: (callback, ms) => {
      if (ms > 50) return setTimeout(callback, ms);
      waits++;
      for (const step of waited) step(waits);
      return setImmediate(callback);
    },
  };
  const background = loadBackground(firefox, {globals});
  const [windowId] = firefox.windows.keys();
  const native = id => [...firefox.tabs.values()].find(item => item.metadata?.id === id);
  const request = (method, params = {}) => background.request(method, {windowId, ...params});
  const saved = (id = "home") => firefox.storage["contexts.v1"][id];
  return {firefox, background, windowId, native, request, saved, waited};
}

test("parking waits until a slow site's address is known", async () => {
  const h = setup([tab("a", null, {active: true}), tab("b")]);
  Object.assign(h.native("b"), SLOW);
  h.waited.push(count => {
    if (count === 3) Object.assign(h.native("b"), {url: "https://slow.example/report", status: "complete"});
  });
  assert.equal((await h.request("context.park")).ok, true);
  assert.deepEqual(
    h.saved().tabs.map(({url}) => url),
    ["https://example.com/a", "https://slow.example/report"],
  );
});

const expectedTabs = context => context.tabs.map(({id, parentId}) => ({id, parentId}));

test("a window that closes while parking or switching waits for an address keeps its latest tabs (#283)", async () => {
  const trip = {id: "trip", name: "Trip", tabs: [tab("x", null, {active: true})]};
  for (const [method, params] of [
    ["context.park", {}],
    ["context.park", {name: "Renamed"}],
    ["context.switch", {contextId: "trip"}],
  ]) {
    const h = setup([tab("a", null, {active: true}), tab("b")], {trip});
    for (const id of ["new", "slow"]) {
      const {result} = await h.request("tab.open", {url: `https://example.com/${id}`, active: false});
      if (id === "slow") Object.assign(h.firefox.tabs.get(result.tabId), {...SLOW, title: "other.example/typed"});
      if (id === "slow") h.background.run(`forgetAddress(${result.tabId})`);
    }
    h.waited.push(count => {
      if (count === 2) void h.firefox.browser.tabs.remove(h.firefox.windowTabs(h.windowId).map(item => item.id));
    });
    const reply = await h.request(method, params);
    assert.equal(reply.ok, false, "there is nothing left to park");
    assert.deepEqual(
      h.saved().tabs.map(({url}) => url),
      ["https://example.com/a", "https://example.com/b", "https://example.com/new", "about:blank"],
      method,
    );
    assert.equal(h.saved().name, "Home");
  }
});

test("parking saves what the wait's own save stored, with the addresses that arrived (#283)", async () => {
  const h = setup([tab("a", null, {active: true}), tab("b")]);
  Object.assign(h.native("b"), SLOW);
  h.waited.push(count => {
    if (count === 3) Object.assign(h.native("b"), {url: "https://slow.example/report", status: "complete"});
  });
  assert.equal((await h.request("context.park", {name: "Later"})).ok, true);
  assert.equal(h.saved().name, "Later");
  assert.equal(h.saved().tabs[1].url, "https://slow.example/report");
  assert.equal(h.saved().window.savedAt, h.saved().savedAt, "a window that comes back is the context's");
});

test("parking and switching stop, and close nothing, while an address is unknown", async () => {
  const trip = {id: "trip", name: "Trip", tabs: [tab("x", null, {active: true})]};
  for (const state of [
    SLOW,
    {...SLOW, title: "New Tab"},
    {...SLOW, status: "complete"},
    {...SLOW, url: "about:newtab"},
    {...SLOW, url: "about:home", title: "New Tab"},
    {...SLOW, url: "chrome://browser/content/blanktab.html", title: "New Tab"},
  ]) {
    for (const [method, params] of [
      ["context.park", {}],
      ["context.switch", {contextId: "trip"}],
    ]) {
      const h = setup([tab("a", null, {active: true}), tab("b")], {trip});
      const before = expectedTabs(h.saved());
      Object.assign(h.native("b"), state);
      const reply = await h.request(method, params);
      assert.equal(reply.code, "tabsNotLoaded", `${method} ${JSON.stringify(state)}`);
      assert.deepEqual(reply.params, [state.title]);
      assert.deepEqual(expectedTabs(h.saved()), before);
      assert.deepEqual([...h.firefox.windows.keys()], [h.windowId], "no window opened or closed");
    }
  }
});

test("new tabs, blank pages and ordinary titles do not stop parking", async () => {
  const h = setup([tab("a", null, {active: true}), tab("b"), tab("c"), tab("d")]);
  Object.assign(h.native("b"), {url: "about:newtab", status: "complete", title: "New Tab"});
  Object.assign(h.native("c"), {url: "about:blank", status: "complete", title: ""});
  Object.assign(h.native("d"), {url: "about:blank", status: "complete", title: "Draft no. 2 / final"});
  assert.equal((await h.request("context.park")).ok, true);
});

test("a tab that Context Tree opened is saved with its address at once", async () => {
  const h = setup([tab("a", null, {active: true}), tab("k", "a")]);
  const {result} = await h.request("tab.open", {url: "https://slow.example/very/long?x=1", active: false});
  Object.assign(h.firefox.tabs.get(result.tabId), SLOW);
  // Closed with its branch, it comes back with its address too.
  await h.request("tab.close", {tabIds: [result.id], undoable: true});
  await h.request("branch.undo");
  const again = h.firefox.windowTabs(h.windowId).at(-1);
  assert.equal(again.url, "https://slow.example/very/long?x=1");
  Object.assign(h.firefox.tabs.get(again.id), SLOW);
  assert.equal((await h.request("context.park")).ok, true);
  assert.equal(h.saved().tabs.at(-1).url, "https://slow.example/very/long?x=1");
});

test("a context can be parked right after it opens", async () => {
  const trip = {id: "trip", name: "Trip", tabs: [tab("x", null, {active: true}), tab("y")]};
  const h = setup([tab("a", null, {active: true})], {trip});
  const {result} = await h.request("context.open", {contextId: "trip"});
  Object.assign(h.native("x"), {...SLOW, title: "example.com/x"});
  assert.equal((await h.request("context.park", {windowId: result.windowId})).ok, true);
  assert.deepEqual(
    h.saved("trip").tabs.map(({url}) => url),
    ["https://example.com/x", "https://example.com/y"],
  );
});

test("an address is forgotten once the tab shows another page", async () => {
  const h = setup([tab("a", null, {active: true})]);
  const {result} = await h.request("tab.open", {url: "https://one.example/", active: false});
  const native = h.firefox.tabs.get(result.tabId);
  native.url = "https://two.example/";
  h.firefox.events.tabs.onUpdated.fire(native.id, {url: native.url}, native);
  Object.assign(native, {url: "about:blank", status: "complete", title: ""});
  await h.request("context.park");
  assert.equal(h.saved().tabs.at(-1).url, "about:blank");
});

test("a page keeps its saved title when its context is parked before the site answers (#289)", async () => {
  const report = tab("x", null, {active: true, title: "Weekly report", pageTitle: "Weekly report"});
  const named = tab("n", null, {label: "Mine", title: "Mine", pageTitle: "Budget"});
  const trip = {id: "trip", name: "Trip", tabs: [report, named]};
  const titles = h => h.saved("trip").tabs.map(({title, pageTitle, url}) => [title, pageTitle, url]);
  const h = setup([tab("a", null, {active: true})], {trip});
  const before = titles(h);
  for (let round = 0; round < 3; round++) {
    const {windowId} = (await h.request("context.open", {contextId: "trip"})).result;
    for (const id of ["x", "n"]) {
      Object.assign(h.native(id), {...SLOW, title: `example.com/${id}`});
      const item = structuredClone(h.native(id));
      h.firefox.events.tabs.onUpdated.fire(item.id, {title: item.title, status: "loading"}, item);
    }
    const params = round === 1 ? ["context.switch", {windowId, contextId: "home"}] : ["context.park", {windowId}];
    assert.equal((await h.request(...params)).ok, true);
    assert.deepEqual(titles(h), before, params[0]);
  }
});

test("an address typed over one that Context Tree opened is not lost to the first (#281)", async () => {
  const trip = {id: "trip", name: "Trip", tabs: [tab("x", null, {active: true, title: "example.com/news"}), tab("y")]};
  const open = async () => {
    const h = setup([tab("a", null, {active: true})], {trip});
    const {windowId} = (await h.request("context.open", {contextId: "trip"})).result;
    const change = async changes => {
      Object.assign(h.native("x"), changes);
      h.firefox.events.tabs.onUpdated.fire(h.native("x").id, changes, structuredClone(h.native("x")));
      await h.background.idle();
    };
    await change({...SLOW, title: "example.com/x"});
    return {h, windowId, change, park: () => h.request("context.park", {windowId})};
  };
  const typed = await open();
  await typed.change({title: "second.example/page?q=1"});
  const reply = await typed.park();
  assert.deepEqual([reply.code, reply.params], ["tabsNotLoaded", ["second.example/page?q=1"]]);
  assert.equal(typed.h.saved("trip").tabs[0].url, "https://example.com/x", "nothing is saved in its place");
  await typed.change({url: "https://second.example/page?q=1", title: "Second", status: "complete"});
  assert.equal((await typed.park()).ok, true);
  assert.equal(typed.h.saved("trip").tabs[0].url, "https://second.example/page?q=1");

  // Titles that do not tell of another address: Firefox's, the known address, and the title of the saved page.
  for (const title of ["New Tab", "", "www.example.com/x", "example.com/news"]) {
    const {h, change, park} = await open();
    await change({title});
    assert.equal((await park()).ok, true, title);
    assert.equal(h.saved("trip").tabs[0].url, "https://example.com/x");
  }
});

test("a client's move into a parked context stops before it starts when a moving tab has no address", async () => {
  const trip = {id: "trip", name: "Trip", tabs: [tab("x", null, {active: true})]};
  const h = setup([tab("a", null, {active: true}), tab("b")], {trip});
  Object.assign(h.native("b"), SLOW);
  const {steps} = await h.background.call("actionSteps", [
    {type: "move", contextId: "home", destinationId: "trip", tabIds: ["b"]},
  ]);
  await assert.rejects(h.background.call("applyActionStep", JSON.parse(JSON.stringify(steps[0]))), /not loaded yet/);
  assert.equal(h.firefox.windows.size, 1);
  assert.equal(h.native("b").windowId, h.windowId);
});

test("a waiting tab is told from a blank page by the title that Firefox gives it", async () => {
  const {background} = setup([tab("a")]);
  const waits = title => background.sandbox.awaitsSite({url: "about:blank", status: "complete", title});
  for (const title of [
    "example.com",
    "example.com/",
    "127.0.0.1:8080/x?y=1",
    "10.0.0.1",
    "[::1]:9/v6",
    "localhost:3000",
    "router/admin",
    "user:pw@d.test/x",
    "bücher.example/ü",
    `long.example/${"a".repeat(240)}`,
  ])
    assert.equal(waits(title), true, title);
  for (const title of ["", undefined, "New Tab", "Nowa karta", "Untitled", "Draft no. 2", "Total: 5", "Notes: a/b"])
    assert.equal(waits(title), false, String(title));
});

test("the message names three tabs at most, shortens long names, and says while it waits", async () => {
  const h = setup([tab("a", null, {active: true}), tab("b"), tab("c"), tab("d"), tab("e")]);
  for (const id of ["b", "c", "d", "e"])
    Object.assign(h.native(id), {...SLOW, title: `${id}.example/${"x".repeat(80)}`});
  const sent = [];
  h.firefox.browser.runtime.sendMessage = async message => sent.push(message);
  const {params} = await h.request("context.park");
  const name = id => `${id}.example/${"x".repeat(50)}…`;
  assert.deepEqual(params, [`${name("b")}, ${name("c")}, ${name("d")}, …`]);
  assert.deepEqual(
    sent.flatMap(message => message.waitingForTabs ?? []),
    [h.windowId],
    "said once",
  );
});

test("a start page that is not loading anything parks at once", async () => {
  const h = setup([tab("a", null, {active: true})]);
  Object.assign(h.native("a"), {url: "about:home", status: "complete", title: "New Tab"});
  assert.equal((await h.request("context.park")).ok, true);
});
