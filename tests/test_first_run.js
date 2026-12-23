"use strict";

// The getting-started steps: when the page opens, and what checks a step off (extension/first-run.js).

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {createFirefox, loadBackground, tab} = require("./helpers/firefox");

const KEY = "firstRun.v1";
const WELCOME = "moz-extension://test/options.html#welcome";

async function start(options = {}) {
  const firefox = createFirefox(options);
  const {windowId, tabIds} = firefox.openWindow(
    [
      {url: "https://example.com/one", title: "One", active: true},
      {url: "https://example.com/two", title: "Two"},
    ],
    {focused: true},
  );
  const background = loadBackground(firefox);
  await background.idle();
  const tree = async () => (await background.request("tree.get", {windowId})).result;
  return {firefox, windowId, tabIds, tree, ...background};
}

async function install(h, details = {reason: "install"}) {
  h.firefox.events.runtime.onInstalled.fire(details);
  await h.idle();
}

const welcomeTabs = ({firefox}) => [...firefox.tabs.values()].filter(({url}) => url === WELCOME).length;
const state = ({firefox}) => firefox.storage[KEY];
const done = h => [...(state(h)?.done ?? [])].sort();

async function installed(options) {
  const h = await start(options);
  await install(h);
  return h;
}

test("a fresh install opens the steps once", async () => {
  const h = await installed();
  assert.equal(welcomeTabs(h), 1);
  assert.deepEqual(state(h), {done: []});
  await install(h);
  assert.equal(welcomeTabs(h), 1, "a second install event opens nothing");
});

test("an update, a browser start and a temporary add-on open nothing and check nothing", async () => {
  for (const details of [
    {reason: "update", previousVersion: "0.27.0"},
    {reason: "browser_update"},
    {reason: "install", temporary: true},
  ]) {
    const h = await start();
    await install(h, details);
    await h.request("context.bind", {windowId: h.windowId, name: "Work"});
    assert.equal(welcomeTabs(h), 0, details.reason);
    assert.equal(state(h), undefined, details.reason);
  }
  const h = await start();
  h.firefox.events.runtime.onStartup.fire();
  await h.idle();
  assert.equal(state(h), undefined);
});

test("someone who already has contexts is not bothered", async () => {
  const h = await installed({contexts: {work: {id: "work", name: "Work", tabs: [tab("a")]}}});
  assert.equal(welcomeTabs(h), 0);
  assert.equal(state(h), undefined);
});

test("naming a window, with any command, checks its step", async () => {
  const h = await installed();
  const failed = await h.request("context.bind", {windowId: h.windowId, name: ""});
  assert.equal(failed.ok, false);
  assert.deepEqual(done(h), [], "a failed command checks nothing");
  await h.request("context.bind", {windowId: h.windowId, name: "Work"});
  assert.deepEqual(done(h), ["name"]);

  const created = await installed();
  await created.request("context.create", {name: "Trip"});
  assert.deepEqual(done(created), ["name"]);

  const moved = await installed();
  const [first] = await moved.tree();
  await moved.request("tab.move", {windowId: moved.windowId, tabIds: [first.id], newContextName: "New"});
  assert.deepEqual(done(moved), ["move", "name"]);
});

test("a link opened in a new tab, a new child tab and a nested tab check the child step", async () => {
  const link = await installed();
  const opened = await link.firefox.browser.tabs.create({
    windowId: link.windowId,
    url: "https://example.com/child",
    openerTabId: link.tabIds[0],
  });
  link.firefox.events.tabs.onCreated.fire(opened);
  await link.idle();
  assert.deepEqual(done(link), ["child"]);

  // The sidebar can read the tree, which stores the new tab, before the background hears of the tab.
  const read = await installed();
  const child = await read.firefox.browser.tabs.create({
    windowId: read.windowId,
    url: "https://example.com/child",
    openerTabId: read.tabIds[0],
  });
  await read.tree();
  read.firefox.events.tabs.onCreated.fire(child);
  await read.idle();
  assert.deepEqual(done(read), ["child"]);

  const plain = await installed();
  const other = await plain.firefox.browser.tabs.create({windowId: plain.windowId, url: "https://example.com/x"});
  plain.firefox.events.tabs.onCreated.fire(other);
  await plain.request("tab.open", {windowId: plain.windowId, url: "about:newtab"});
  assert.deepEqual(done(plain), [], "a tab at the top level is no child");
  const [first] = await plain.tree();
  await plain.request("tab.open", {windowId: plain.windowId, url: "about:newtab", parentId: first.id});
  assert.deepEqual(done(plain), ["child"]);

  const nested = await installed();
  const [one, two] = await nested.tree();
  const place = {windowId: nested.windowId, tabId: two.id, targetId: one.id};
  await nested.request("tab.place", {...place, position: "before"});
  assert.deepEqual(done(nested), ["move"]);
  await nested.request("tab.place", {...place, position: "inside"});
  assert.deepEqual(done(nested), ["child", "move"]);
});

test("parking checks its step, and reopening the context checks no other", async () => {
  const h = await installed({
    storage: {[KEY]: {done: []}},
    contexts: {old: {id: "old", name: "Old", tabs: [tab("a"), tab("b", "a")]}},
  });
  const {result} = await h.request("context.open", {contextId: "old"});
  for (const item of h.firefox.windowTabs(result.windowId)) h.firefox.events.tabs.onCreated.fire(item);
  await h.idle();
  assert.deepEqual(done(h), [], "tabs that Context Tree opens again don't count");
  assert.equal((await h.request("context.park", {windowId: result.windowId})).ok, true);
  assert.deepEqual(done(h), ["park"]);

  const unnamed = await installed();
  await unnamed.request("context.park", {windowId: unnamed.windowId, name: "Later"});
  assert.deepEqual(done(unnamed), ["name", "park"]);
});

test("a tool's changes count, but not the parking that a move to a parked context needs", async () => {
  const h = await start({
    storage: {[KEY]: {done: []}},
    contexts: {
      open: {id: "open", name: "Open", tabs: [tab("a"), tab("b")]},
      parked: {id: "parked", name: "Parked", tabs: [tab("c")]},
    },
    live: ["open"],
  });
  h.sandbox.record = {completed: 0};
  h.sandbox.operations = [{type: "move", contextId: "open", destinationId: "parked", tabIds: ["a"]}];
  await h.run(`(async () => {
    checkActionAuthorization = async () => {};
    applyActionStep = async () => {};
    await runActionSteps(record, operations.map(operation => ({operation})), async () => {});
  })()`);
  assert.deepEqual(done(h), ["move"]);
  await h.run(`runActionSteps(record, [{operation: {type: "reparent", parentId: "b"}}], async () => {})`);
  assert.deepEqual(done(h), ["child", "move"]);
});

test("steps stay checked, and nothing is written once they are all done or hidden", async () => {
  const h = await installed();
  let writes = 0;
  h.firefox.fault.storageSet = values => {
    if (KEY in values) writes++;
    return false;
  };
  await h.request("context.bind", {windowId: h.windowId, name: "Work"});
  await h.request("context.bind", {windowId: h.windowId, name: "Play"});
  assert.equal(writes, 1);

  await h.request("first-run.set", {shown: false});
  assert.deepEqual(state(h), {done: ["name"], hidden: true});
  assert.equal(h.run("firstRunWaiting.size"), 0);
  const [one, two] = await h.tree();
  await h.request("tab.place", {windowId: h.windowId, tabId: two.id, targetId: one.id, position: "before"});
  assert.deepEqual(done(h), ["name"], "hidden steps are not checked off");

  await h.request("first-run.set", {shown: true});
  await h.request("tab.place", {windowId: h.windowId, tabId: two.id, targetId: one.id, position: "inside"});
  await h.request("context.park", {windowId: h.windowId});
  assert.deepEqual(done(h), ["child", "move", "name", "park"]);
  assert.equal(h.run("firstRunWaiting.size"), 0);
});

test("the step about the browser's own tabs is checked by hand and can be unchecked", async () => {
  const h = await installed();
  await h.request("first-run.set", {tabs: true});
  await h.request("first-run.set", {tabs: true});
  assert.deepEqual(done(h), ["tabs"]);
  await h.request("first-run.set", {tabs: false});
  assert.deepEqual(done(h), []);
});

test("progress survives a restart, and a failed write leaves the command's result alone", async () => {
  const h = await start({storage: {[KEY]: {done: ["name"]}}});
  const [one, two] = await h.tree();
  h.firefox.fault.storageSet = values => KEY in values;
  const place = {windowId: h.windowId, tabId: two.id, targetId: one.id, position: "before"};
  assert.equal((await h.request("tab.place", place)).ok, true);
  assert.deepEqual(done(h), ["name"]);
  h.firefox.fault.storageSet = null;
  await h.request("tab.place", place);
  assert.deepEqual(done(h), ["move", "name"]);
});
