"use strict";

// Parking Firefox's last window leaves a blank one, so that Firefox stays open. It closes when a context is opened again,
// unless it is in use (#117).

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {createFirefox, loadBackground, tab} = require("./helpers/firefox");

async function parked() {
  const firefox = createFirefox({
    contexts: {
      work: {id: "work", name: "Work", tabs: [tab("a", null, {active: true})]},
      trip: {id: "trip", name: "Trip", tabs: [tab("t", null, {active: true})]},
    },
    live: ["work"],
  });
  const h = {firefox, ...loadBackground(firefox)};
  await h.idle();
  assert.equal((await h.request("context.park", {windowId: [...firefox.windows.keys()][0]})).ok, true);
  const [spare, ...others] = firefox.windows.values();
  assert.deepEqual([spare.contextId, others.length], [undefined, 0], "one blank window keeps Firefox open");
  return {h, firefox, spare: spare.id, blank: firefox.windowTabs(spare.id)[0].id};
}
const contextsOpen = firefox => [...firefox.windows.values()].map(win => win.contextId);

for (const [how, method, params] of [
  ["opening the context", "context.open", {contextId: "work"}],
  ["opening another context", "context.open", {contextId: "trip"}],
  ["opening a saved tab", "tab.reveal", {contextId: "work", tabId: "a"}],
]) {
  test(`the blank window that parking the last one left closes after ${how}`, async () => {
    const {h, firefox} = await parked();
    // Also after the background restarts.
    const again = loadBackground(firefox);
    await again.idle();
    const reply = await again.request(method, params);
    assert.equal(reply.ok, true, reply.error);
    assert.deepEqual(contextsOpen(firefox), [params.contextId]);
    assert.equal((await h.request("window.list")).result[0].id, reply.result.windowId);
  });
}

test("a blank window that is in use, or that the user opened, stays", async () => {
  const uses = {
    "a page": async ({firefox, blank}) =>
      Object.assign(firefox.tabs.get(blank), {url: "https://example.com/p", title: "P"}),
    "a page that loads": async ({firefox, blank}) => Object.assign(firefox.tabs.get(blank), {status: "loading"}),
    "an address that waits for its site": async ({firefox, blank}) =>
      Object.assign(firefox.tabs.get(blank), {title: "example.com/slow"}),
    "a second tab": async ({firefox, spare}) => firefox.browser.tabs.create({windowId: spare, url: "about:newtab"}),
    "pages that were opened and closed there": async ({firefox, spare}) => {
      const page = await firefox.browser.tabs.create({windowId: spare, url: "https://example.com/p", active: false});
      await firefox.browser.tabs.remove(page.id);
    },
    "a new tab in place of the blank one": async ({firefox, spare, blank}) => {
      await firefox.browser.tabs.create({windowId: spare, url: "about:newtab", active: true});
      await firefox.browser.tabs.remove(blank);
      firefox.recentlyClosed.length = 0;
    },
    "a pin": async ({firefox, blank}) => Object.assign(firefox.tabs.get(blank), {pinned: true}),
    "a note": async ({h, spare}) => {
      const {result} = await h.request("tree.get", {windowId: spare});
      await h.request("tab.note.set", {windowId: spare, tabId: result[0].id, note: "Later"});
    },
    "a name": async ({h, spare}) => h.request("context.bind", {windowId: spare, name: "New"}),
  };
  for (const [name, use] of Object.entries(uses)) {
    const state = await parked();
    await use(state);
    await state.h.request("context.open", {contextId: "work"});
    assert.equal(state.firefox.windows.has(state.spare), true, name);
  }
  const {h, firefox, spare} = await parked();
  const own = await firefox.browser.windows.create({url: "about:blank"});
  await h.request("context.open", {contextId: "work"});
  assert.deepEqual([firefox.windows.has(own.id), firefox.windows.has(spare)], [true, false]);
});
