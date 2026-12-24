"use strict";

// A page that fails to load is titled by Firefox ("Problem loading page", in Firefox's language). Saving its context
// keeps the page's own title (#218).

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {createFirefox, loadBackground, tab} = require("./helpers/firefox");

const ERROR_ICON = "chrome://global/skin/icons/info.svg";
const ERROR_TITLE = "Problem z wczytaniem strony";

function setup(tabs) {
  const firefox = createFirefox({contexts: {work: {id: "work", name: "Work", tabs}}});
  const h = loadBackground(firefox);
  const find = title => [...firefox.tabs.values()].find(item => item.url.includes(title));
  // Firefox changes a tab's title and icon in steps, each with its own event.
  const change = (item, changes) => {
    Object.assign(item, changes);
    firefox.events.tabs.onUpdated.fire(item.id, changes, structuredClone(item));
  };
  return {
    ...h,
    firefox,
    find,
    change,
    // The steps Firefox 163 takes when a load fails: the address, one or two error titles, and the icon about 100 ms
    // later.
    async fail(item, icon = ERROR_ICON, titles = [ERROR_TITLE]) {
      change(item, {title: item.url.replace(/^https?:\/\/(www\.)?/, "")});
      change(item, {status: "complete"});
      for (const title of titles) {
        change(item, {title});
        await h.request("tree.get", {windowId: item.windowId});
      }
      change(item, {favIconUrl: icon});
    },
    load(item, title) {
      change(item, {status: "loading"});
      delete item.favIconUrl;
      change(item, {title});
      change(item, {status: "complete"});
    },
    async open() {
      const {result} = await h.request("context.open", {contextId: "work"});
      return result.windowId;
    },
    async park(windowId) {
      await firefox.browser.windows.create({});
      const reply = await h.request("context.park", {windowId});
      assert.equal(reply.ok, true, reply.error);
    },
    saved: () =>
      firefox.storage["contexts.v1"].work.tabs.map(({title, pageTitle, label}) => ({title, pageTitle, label})),
  };
}

const saved = (id, title, extra = {}) => tab(id, null, {title, pageTitle: title, ...extra});

for (const [failure, icon, titles] of [
  ["an unreachable page", "info", [ERROR_TITLE]],
  ["a certificate error", "warning", [ERROR_TITLE, "Ostrzeżenie: potencjalne zagrożenie"]],
  ["a certificate error that skips the first title", "warning", ["Ostrzeżenie: potencjalne zagrożenie"]],
  ["a blocked port", "info", [ERROR_TITLE, "Zablokowana strona"]],
  ["a blocked site", "blocked", ["Zablokowana strona"]],
]) {
  test(`parking keeps the page title after ${failure}, also after another try`, async () => {
    const h = setup([saved("report", "Weekly report", {active: true})]);
    const windowId = await h.open();
    for (let attempt = 0; attempt < 2; attempt++) {
      await h.fail(h.find("report"), `chrome://global/skin/icons/${icon}.svg`, titles);
    }
    await h.park(windowId);
    assert.deepEqual(h.saved(), [{title: "Weekly report", pageTitle: "Weekly report", label: null}]);
  });
}

test("a named tab keeps its name and its page title after a failed load", async () => {
  const h = setup([saved("report", "Weekly report", {active: true, label: "Mine", title: "Mine"})]);
  h.firefox.storage["contexts.v1"].work.tabs[0].pageTitle = "Weekly report";
  const windowId = await h.open();
  await h.fail(h.find("report"));
  await h.park(windowId);
  assert.deepEqual(h.saved(), [{title: "Mine", pageTitle: "Weekly report", label: "Mine"}]);
});

test("a page that loads again, or gets a new title, saves its new title", async () => {
  const h = setup([saved("report", "Weekly report", {active: true})]);
  const windowId = await h.open();
  const item = h.find("report");
  await h.fail(item);
  h.load(item, "Weekly report 2");
  await h.request("context.save", {windowId});
  assert.equal(h.saved()[0].pageTitle, "Weekly report 2");
  await h.fail(item);
  await h.fail(item);
  await h.park(windowId);
  assert.equal(h.saved()[0].pageTitle, "Weekly report 2");
});

test("a title learned after the context was saved is kept, also when nothing read the tab before it failed", async () => {
  const h = setup([saved("report", "Weekly report", {active: true})]);
  const windowId = await h.open();
  const {id} = await h.firefox.browser.tabs.create({windowId, url: "https://www.example.com/new?q=a b"});
  const item = h.firefox.tabs.get(id);
  h.load(item, "New page");
  await h.fail(item);
  await h.park(windowId);
  assert.deepEqual(h.saved()[1], {title: "New page", pageTitle: "New page", label: null});
});

test("a failed page without a known title is saved with its address, not Firefox's error title", async () => {
  const h = setup([saved("report", "Weekly report", {active: true})]);
  const windowId = await h.open();
  const item = h.find("report");
  h.change(item, {url: "https://example.com/elsewhere"});
  await h.fail(item);
  await h.park(windowId);
  assert.deepEqual(h.saved(), [{title: "https://example.com/elsewhere", pageTitle: null, label: null}]);
});

test("Firefox's error title saved by an earlier version is dropped when the page fails again", async () => {
  const h = setup([saved("report", ERROR_TITLE, {active: true})]);
  const windowId = await h.open();
  await h.fail(h.find("report"));
  await h.park(windowId);
  assert.deepEqual(h.saved(), [{title: "https://example.com/report", pageTitle: null, label: null}]);
});

test("the title survives a restart of the background through the saved context", async () => {
  const h = setup([saved("report", "Weekly report", {active: true})]);
  const windowId = await h.open();
  await h.fail(h.find("report"));
  const restarted = loadBackground(h.firefox);
  const reply = await restarted.request("context.save", {windowId});
  assert.equal(reply.ok, true, reply.error);
  assert.equal(h.saved()[0].pageTitle, "Weekly report");
});

test("a page with its own icon, and a PDF with Firefox's icon, save the title they show", async () => {
  for (const favIconUrl of ["https://example.com/icon.png", "chrome://global/skin/icons/pdf.svg", undefined]) {
    const h = setup([saved("report", "Weekly report", {active: true})]);
    const windowId = await h.open();
    h.change(h.find("report"), {title: "Problem loading page", favIconUrl});
    await h.park(windowId);
    assert.equal(h.saved()[0].pageTitle, "Problem loading page");
  }
});

test("a failed page reopened in a container keeps its own title", async () => {
  const h = setup([saved("home", "Home", {active: true})]);
  const windowId = await h.open();
  const {cookieStoreId: containerId} = await h.firefox.browser.contextualIdentities.create({name: "Work"});
  const {id} = await h.firefox.browser.tabs.create({windowId, url: "https://example.com/new"});
  h.load(h.firefox.tabs.get(id), "New page");
  const {result} = await h.request("tree.get", {windowId});
  await h.fail(h.firefox.tabs.get(id));
  await h.firefox.browser.tabs.discard(id);
  const tabIds = [result.find(tab => tab.tabId === id).id];
  const reply = await h.request("tab.reopen-in-container", {windowId, tabIds, containerId});
  assert.equal(reply.ok, true, reply.error);
  await h.park(windowId);
  assert.deepEqual(h.saved()[1], {title: "New page", pageTitle: "New page", label: null});
  assert.equal(h.firefox.storage["contexts.v1"].work.tabs[1].cookieStoreId, containerId);
});

test("Undo close branch brings a failed page back with its own title", async () => {
  const h = setup([saved("home", "Home", {active: true}), saved("report", "Weekly report")]);
  const windowId = await h.open();
  await h.fail(h.find("report"));
  await h.request("tab.close", {windowId, tabIds: ["report"], undoable: true});
  assert.equal(h.firefox.storage["branchUndo.v1"].tabs[0].pageTitle, "Weekly report");
});

// While the tab is open, the sidebar and the palette show the page's earlier title with a mark (#264).

async function shown(h, windowId) {
  const {result: tree} = await h.request("tree.get", {windowId, appearance: true});
  const {result: palette} = await h.request("palette.tabs", {windowId});
  const pick = ({title, pageTitle, failed}) => ({title, pageTitle, failed: failed === true});
  assert.deepEqual(tree.map(pick), palette.map(pick), "the sidebar and the palette show the same");
  return tree.map(pick);
}

for (const icon of ["info", "warning", "blocked"]) {
  test(`a failed page (${icon}) shows its earlier title and is marked until it loads`, async () => {
    const h = setup([saved("report", "Weekly report", {active: true})]);
    const windowId = await h.open();
    const item = h.find("report");
    h.load(item, "Weekly report 2");
    const loaded = [{title: "Weekly report 2", pageTitle: "Weekly report 2", failed: false}];
    assert.deepEqual(await shown(h, windowId), loaded);
    for (let attempt = 0; attempt < 2; attempt++) {
      await h.fail(item, `chrome://global/skin/icons/${icon}.svg`);
      assert.deepEqual(await shown(h, windowId), [{...loaded[0], failed: true}]);
      h.change(item, {status: "loading"});
      assert.deepEqual(await shown(h, windowId), [{...loaded[0], failed: true}], "another try keeps the title");
    }
    h.load(item, "Weekly report 3");
    assert.deepEqual(await shown(h, windowId), [
      {title: "Weekly report 3", pageTitle: "Weekly report 3", failed: false},
    ]);
  });
}

test("a failed page that never had a title shows its address", async () => {
  const h = setup([saved("report", "Weekly report", {active: true})]);
  const windowId = await h.open();
  const {id} = await h.firefox.browser.tabs.create({windowId, url: "https://example.com/new"});
  await h.fail(h.firefox.tabs.get(id));
  assert.deepEqual((await shown(h, windowId))[1], {title: "https://example.com/new", pageTitle: null, failed: true});
});

test("a renamed tab keeps its name when its page fails, and naming it like the page removes the name", async () => {
  const h = setup([saved("report", "Weekly report", {active: true, label: "Mine", title: "Mine"})]);
  h.firefox.storage["contexts.v1"].work.tabs[0].pageTitle = "Weekly report";
  const windowId = await h.open();
  await h.fail(h.find("report"));
  assert.deepEqual(await shown(h, windowId), [{title: "Mine", pageTitle: "Weekly report", failed: true}]);
  const {result: tree} = await h.request("tree.get", {windowId});
  const reply = await h.request("tab.name.set", {windowId, tabId: tree[0].id, name: "Weekly report"});
  assert.deepEqual(reply.result, {name: ""});
  assert.deepEqual(await shown(h, windowId), [{title: "Weekly report", pageTitle: "Weekly report", failed: true}]);
});

test("after a restart of the background, a failed page's title comes from the saved context", async () => {
  const h = setup([saved("report", "Weekly report", {active: true})]);
  const windowId = await h.open();
  await h.fail(h.find("report"));
  const restarted = loadBackground(h.firefox);
  assert.deepEqual(await shown(restarted, windowId), [
    {title: "Weekly report", pageTitle: "Weekly report", failed: true},
  ]);
});

test("a tab whose failed page was left for another address is not marked", async () => {
  const h = setup([saved("report", "Weekly report", {active: true})]);
  const windowId = await h.open();
  const item = h.find("report");
  await h.fail(item);
  h.change(item, {url: "https://example.com/other", status: "loading"});
  assert.equal((await shown(h, windowId))[0].failed, false);
});

test("a working page that clears its title and sets another one shows the new title, without a mark", async () => {
  const h = setup([saved("report", "Inbox", {active: true})]);
  const windowId = await h.open();
  const item = h.find("report");
  h.load(item, "Inbox");
  h.change(item, {title: item.url.replace("https://", "")});
  h.change(item, {title: "Inbox (2)"});
  assert.deepEqual(await shown(h, windowId), [{title: "Inbox (2)", pageTitle: "Inbox (2)", failed: false}]);
  h.change(item, {title: "Inbox (3)"});
  assert.deepEqual(await shown(h, windowId), [{title: "Inbox (3)", pageTitle: "Inbox (3)", failed: false}]);
  await h.request("context.save", {windowId});
  assert.equal(h.saved()[0].pageTitle, "Inbox (3)");
});

test("a crashed tab shows Firefox's title without a mark, and its context keeps the page's title", async () => {
  const h = setup([saved("report", "Weekly report", {active: true})]);
  const windowId = await h.open();
  const item = h.find("report");
  h.load(item, "Weekly report");
  h.change(item, {title: item.url.replace("https://", "")});
  h.change(item, {title: "Awaria karty"});
  assert.deepEqual(await shown(h, windowId), [{title: "Awaria karty", pageTitle: "Awaria karty", failed: false}]);
  await h.request("context.save", {windowId});
  assert.equal(h.saved()[0].pageTitle, "Weekly report");

  // Learning the page's title again, as for a reopened tab, makes the guess no surer.
  h.run(`seedPageTitle(${item.id}, ${JSON.stringify(item.url)}, "Weekly report")`);
  assert.equal((await shown(h, windowId))[0].failed, false);

  // A failed load after that is sure again.
  h.change(item, {status: "loading"});
  await h.fail(item);
  assert.deepEqual(await shown(h, windowId), [{title: "Weekly report", pageTitle: "Weekly report", failed: true}]);
  await h.park(windowId);
  assert.equal(h.saved()[0].pageTitle, "Weekly report");
});

// A failed tab whose title only its saved context has: its context was opened after a restart.
async function failedAfterRestart(tabs = [saved("report", "Weekly report", {active: true})]) {
  const h = setup(tabs);
  const windowId = await h.open();
  await h.fail(h.find("report"));
  return {firefox: h.firefox, windowId, item: h.find("report"), fail: h.fail, ...loadBackground(h.firefox)};
}

test("a failed tab moved to a new context after a restart keeps its title there (#370)", async () => {
  const h = await failedAfterRestart([saved("home", "Home", {active: true}), saved("report", "Weekly report")]);
  const {windowId} = h;
  const reply = await h.request("tab.move", {windowId, tabIds: ["report"], newContextName: "Later"});
  assert.equal(reply.ok, true, reply.error);
  assert.deepEqual(
    (await shown(h, h.firefox.tabs.get(h.item.id).windowId)).filter(tab => tab.failed),
    [{title: "Weekly report", pageTitle: "Weekly report", failed: true}],
  );
  const later = Object.values(h.firefox.storage["contexts.v1"]).find(context => context.name === "Later");
  assert.deepEqual(
    later.tabs.map(({title, pageTitle}) => ({title, pageTitle})),
    [{title: "Weekly report", pageTitle: "Weekly report"}],
  );
});

test("a failed tab found in its saved context keeps its title when that context no longer has it (#370)", async () => {
  const h = await failedAfterRestart();
  await shown(h, h.windowId);
  h.firefox.storage["contexts.v1"].work.tabs = [];
  assert.equal((await shown(h, h.windowId))[0].title, "Weekly report");
});

for (const [how, duplicate] of [
  [
    "Context Tree",
    async h => {
      const reply = await h.request("tab.duplicate", {windowId: h.windowId, tabIds: ["report"]});
      assert.equal(reply.ok, true, reply.error);
    },
  ],
  // Firefox's own copy has the ID that Context Tree stored for the tab, until the window is read.
  [
    "Firefox",
    async h => {
      const {id} = await h.firefox.browser.tabs.duplicate(h.item.id);
      const value = await h.firefox.browser.sessions.getTabValue(h.item.id, "node");
      await h.firefox.browser.sessions.setTabValue(id, "node", value);
    },
  ],
  // Usually its creation is reported first, and then the copy has an ID of its own before the window is read.
  [
    "Firefox, reported as created",
    async h => {
      const {id} = await h.firefox.browser.tabs.duplicate(h.item.id);
      const value = await h.firefox.browser.sessions.getTabValue(h.item.id, "node");
      await h.firefox.browser.sessions.setTabValue(id, "node", value);
      const created = {...h.firefox.tabs.get(id), url: "about:blank", title: "", status: "loading"};
      h.firefox.events.tabs.onCreated.fire(structuredClone(created));
      await h.idle();
    },
  ],
]) {
  test(`a copy of a failed tab made by ${how} has its title, also in its saved context (#370)`, async () => {
    const h = await failedAfterRestart();
    await shown(h, h.windowId);
    await duplicate(h);
    await shown(h, h.windowId);
    const copy = [...h.firefox.tabs.values()].find(item => item.id !== h.item.id && item.url === h.item.url);
    delete copy.favIconUrl;
    await h.fail(copy);
    const expected = {title: "Weekly report", pageTitle: "Weekly report", failed: true};
    assert.deepEqual(await shown(h, h.windowId), [expected, expected]);
    await h.request("context.save", {windowId: h.windowId});
    assert.deepEqual(
      h.firefox.storage["contexts.v1"].work.tabs.map(({pageTitle}) => pageTitle),
      ["Weekly report", "Weekly report"],
    );
  });
}

test("an unloaded tab that Firefox reopened with its page's title and the error icon keeps that title (#370)", async () => {
  const h = setup([saved("home", "Home", {active: true}), saved("report", "Weekly report")]);
  const windowId = await h.open();
  Object.assign(h.find("report"), {discarded: true, title: "Weekly report", favIconUrl: ERROR_ICON});
  const restarted = loadBackground(h.firefox);
  const expected = {title: "Weekly report", pageTitle: "Weekly report", failed: true};
  assert.deepEqual((await shown(restarted, windowId))[1], expected);
  await restarted.request("context.save", {windowId});
  assert.equal(h.saved()[1].pageTitle, "Weekly report");
});

test("a copy that has gone to another address keeps that page's title (#370)", async () => {
  const h = setup([saved("report", "Weekly report", {active: true})]);
  const windowId = await h.open();
  const {browser} = h.firefox;
  const {id} = await browser.tabs.duplicate(h.find("report").id);
  await browser.sessions.setTabValue(id, "node", await browser.sessions.getTabValue(h.find("report").id, "node"));
  const copy = h.firefox.tabs.get(id);
  h.change(copy, {url: "https://example.com/elsewhere"});
  h.load(copy, "Elsewhere");
  // Without reading the window, as when no sidebar shows it.
  h.change(copy, {title: "example.com/elsewhere"});
  h.change(copy, {title: ERROR_TITLE});
  h.change(copy, {favIconUrl: ERROR_ICON});
  const tree = await shown(h, windowId);
  assert.deepEqual(
    tree.filter(tab => tab.failed),
    [{title: "Elsewhere", pageTitle: "Elsewhere", failed: true}],
  );
});

test("the titles of failed tabs are looked up in the saved contexts once, not on every refresh (#370)", async () => {
  const h = await failedAfterRestart();
  const {local} = h.firefox.browser.storage;
  const {get} = local;
  let reads = 0;
  local.get = keys => {
    if (keys === "contexts.v1") reads++;
    return get(keys);
  };
  const refresh = () => h.request("tree.get", {windowId: h.windowId, appearance: true});
  assert.equal((await refresh()).result[0].title, "Weekly report");
  assert.equal(reads, 1);
  await refresh();
  assert.equal(reads, 1);
});

test("what is stored of a tab never says that its page failed", async () => {
  const h = setup([saved("home", "Home", {active: true}), saved("report", "Weekly report"), saved("plans", "Plans")]);
  const windowId = await h.open();
  await h.fail(h.find("report"));
  await h.fail(h.find("plans"));
  assert.equal((await shown(h, windowId)).filter(tab => tab.failed).length, 2);
  const run = async (method, params) => {
    const reply = await h.request(method, params);
    assert.equal(reply.ok, true, `${method}: ${reply.error}`);
    assert.doesNotMatch(JSON.stringify(h.firefox.storage), /"failed":/, method);
    for (const {id} of h.firefox.tabs.values()) {
      assert.equal("failed" in ((await h.firefox.browser.sessions.getTabValue(id, "node")) ?? {}), false, method);
    }
    return reply.result;
  };
  await run("tab.name.set", {windowId, tabId: "plans", name: "Trip"});
  await run("context.save", {windowId});
  await run("tab.duplicate", {windowId, tabIds: ["report"]});
  await run("tab.close", {windowId, tabIds: ["plans"], undoable: true});
  await run("branch.undo", {});
  await run("tab.move", {windowId, tabIds: ["report"], newContextName: "Later"});
  const later = (await run("context.list")).find(context => context.name === "Later");
  await run("context.park", {windowId: later.windowId});
  await run("context.archive", {contextId: "work"});
});
