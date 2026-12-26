"use strict";

// When a new version of the extension is installed (#421). Firefox closes the extension's own pages then, so the update
// waits while one is open. tests/e2e/scenarios/extension-update.mjs updates it in a real Firefox.

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {createFirefox, loadBackground} = require("./helpers/firefox");

const BASE = "moz-extension://test/";
const WEB = {url: "https://example.com/one", title: "One", active: true};

async function start(tabs) {
  const firefox = createFirefox();
  const {windowId, tabIds} = firefox.openWindow(tabs, {focused: true});
  let reloads = 0;
  firefox.browser.runtime.reload = () => {
    reloads++;
  };
  // Firefox stops the old version, which here goes on without the wait for it.
  const globals = {
    setTimeout: (run, ms) => (ms >= 10000 ? setTimeout(run, ms).unref() : setTimeout(run, ms === 2000 ? 0 : ms)),
  };
  const h = loadBackground(firefox, {globals});
  await h.idle();
  return {
    firefox,
    windowId,
    tabIds,
    ...h,
    reloads: () => reloads,
    offer: () => firefox.events.runtime.onUpdateAvailable.fire({version: "2.0.0"}),
  };
}

test("an update is installed at once when none of the extension's pages is open (#421)", async () => {
  const h = await start([WEB, {url: "moz-extension://another/page.html"}, {url: undefined}]);
  h.offer();
  await h.idle();
  assert.equal(h.reloads(), 1);
});

test("an update waits while one of the extension's pages is open in any window (#421)", async () => {
  for (const page of ["group.html#Research", "placeholder.html#url=about%3Apreferences", "options.html", "tabs.html"]) {
    const h = await start([WEB]);
    const {tabIds} = h.firefox.openWindow([{url: BASE + page, title: page, active: true}, WEB]);
    h.offer();
    await h.idle();
    assert.equal(h.reloads(), 0, page);

    // Firefox offers it again with a later check.
    await h.firefox.browser.tabs.remove(tabIds[0]);
    h.firefox.finishClosing();
    h.offer();
    await h.idle();
    assert.equal(h.reloads(), 1, page);
  }
});

test("an update waits for a request that runs, and looks for open pages after it (#421)", async () => {
  for (const page of [null, {url: `${BASE}group.html#New`}]) {
    const h = await start([WEB]);
    h.run("var release; void serialize(() => new Promise(resolve => { release = resolve; }))");
    h.offer();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(h.reloads(), 0, "a request runs");
    if (page) h.firefox.openWindow([page]);
    h.run("release()");
    await h.idle();
    assert.equal(h.reloads(), page ? 0 : 1);
  }
});

test("nothing starts between the update and the end of the old version (#421)", async () => {
  const h = await start([WEB]);
  const order = [];
  h.firefox.browser.runtime.reload = () => order.push("update");
  h.offer();
  const request = h.request("context.bind", {windowId: h.windowId, name: "Work"}).then(() => order.push("request"));
  await request;
  assert.deepEqual(order, ["update", "request"], "it goes on when the update fails");
});

test("when Firefox can't list the tabs, the update waits, and requests go on (#421)", async () => {
  const h = await start([WEB]);
  const {query} = h.firefox.browser.tabs;
  h.firefox.browser.tabs.query = async () => {
    throw new Error("Not now");
  };
  h.offer();
  await h.idle();
  h.firefox.browser.tabs.query = query;
  assert.equal(h.reloads(), 0);
  assert.equal((await h.request("context.bind", {windowId: h.windowId, name: "Work"})).ok, true);
});

test("the Chrome build does not listen for updates, so Chrome installs them as before (#421)", () => {
  const firefox = createFirefox();
  delete firefox.browser.runtime.getBrowserInfo;
  loadBackground(firefox);
  assert.equal(firefox.events.runtime.onUpdateAvailable.listeners.length, 0);
});
