"use strict";

// The approval screen opens in a popup window that belongs to no context, so opening it cannot change the
// tabs of an action request.
const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const {test} = require("node:test");
const vm = require("node:vm");
const {createFirefox, loadBackground, source, tab} = require("./helpers/firefox");
const {pageContext} = require("./helpers/i18n");

const token = "a".repeat(64);
const digest = createHash("sha256").update(token).digest("hex");
const moveAll = [{type: "move", source: "Sandboxes", destination: "Research", all: true}];
const url = path => `moz-extension://test/${path}`;
const SCREEN = url("options.html#approval-screen");

function harness({live = ["source", "destination"], focus = "source", globals} = {}) {
  const firefox = createFirefox({
    live,
    contexts: {
      source: {id: "source", name: "Sandboxes", tabs: [tab("parent"), tab("child", "parent")]},
      destination: {id: "destination", name: "Research", tabs: [tab("paper")]},
    },
  });
  const background = loadBackground(firefox, {globals});
  const contextWindow = id => [...firefox.windows.values()].find(win => win.contextId === id);
  if (contextWindow(focus)) contextWindow(focus).focused = true;
  return {
    ...firefox,
    ...background,
    contextWindow,
    popups: () => [...firefox.windows.values()].filter(win => win.type === "popup"),
    focused: () => [...firefox.windows.values()].find(win => win.focused),
    contextTabs: id => firefox.windowTabs(contextWindow(id).id).map(item => item.url),
    async prepare(operations = moveAll) {
      const reply = await background.socket("action.prepare", {digest, operations});
      assert.equal(reply.ok, true, reply.error);
      return reply.result.id;
    },
    approve: id => background.message("options.html#approval-screen", {actionSettings: "approve", id}),
    execute: id => background.socket("action.execute", {id, token}),
    // Runs Approve action the way the palette does, in the focused window.
    async open() {
      const elements = new Map();
      const sandbox = pageContext({
        document: {
          getElementById: name => elements.get(name) ?? elements.set(name, {textContent: ""}).get(name),
        },
        window: {close: () => {}},
        browser: {
          ...firefox.browser,
          runtime: {
            ...firefox.browser.runtime,
            sendMessage: message => background.message("contexts.html", message),
          },
        },
      });
      vm.runInContext(source("note-links.js"), sandbox);
      vm.runInContext(source("tab-actions.js"), sandbox);
      vm.runInContext(source("group-actions.js"), sandbox);
      vm.runInContext(source("tab-age.js"), sandbox);
      vm.runInContext(source("host-commands.js"), sandbox);
      vm.runInContext(source("tab-audio.js"), sandbox);
      vm.runInContext(source("tab-failed.js"), sandbox);
      vm.runInContext(source("container-marks.js"), sandbox);
      vm.runInContext(source("split-view.js"), sandbox);
      vm.runInContext(source("shortcuts.js"), sandbox);
      vm.runInContext(source("search-preferences.js"), sandbox);
      const script = source("contexts.js");
      vm.runInContext(script.slice(0, script.indexOf("// ---------- Steps ----------")), sandbox);
      await vm.runInContext('commandEntries().find(entry => entry.id === "approve-action").run()', sandbox);
      return elements.get("status").textContent;
    },
  };
}

for (const focus of ["source", "destination"]) {
  test(`a batch can be approved and executed after Approve action runs in its ${focus} window`, async () => {
    const h = harness({focus});
    const id = await h.prepare();
    assert.equal(await h.open(), "");
    const approved = await h.approve(id);
    assert.equal(approved.ok, true, approved.error);
    assert.equal((await h.execute(id)).result?.state, "succeeded");
    assert.deepEqual(h.contextTabs("destination"), [
      "https://example.com/paper",
      "https://example.com/parent",
      "https://example.com/child",
    ]);
  });
}

test("a real change while the approval screen is open is rejected, before approval and before execution", async () => {
  for (const approveFirst of [false, true]) {
    const h = harness();
    const id = await h.prepare();
    await h.open();
    if (approveFirst) assert.equal((await h.approve(id)).ok, true);
    await h.browser.tabs.create({windowId: h.contextWindow("destination").id, url: "https://example.com/new"});
    const reply = approveFirst ? await h.execute(id) : await h.approve(id);
    assert.equal(reply.ok, false);
    assert.match(reply.error, /Tabs changed in "Research"/);
    assert.equal(h.contextTabs("source").length, 2);
  }
});

test("opening it again focuses the same window without reloading it, also while it loads or is minimized", async () => {
  const h = harness();
  const {create} = h.browser.windows;
  h.browser.windows.create = async options => {
    const win = await create(options);
    for (const item of h.tabs.values()) if (item.windowId === win.id) item.url = "about:blank";
    return win;
  };
  h.browser.tabs.update = () => assert.fail("the page must not reload");
  await Promise.all([h.open(), h.open()]);
  await h.open();
  assert.equal(h.popups().length, 1);
  const [popup] = h.popups();
  for (const item of h.tabs.values()) if (item.windowId === popup.id) item.url = SCREEN;
  await h.browser.windows.update(h.contextWindow("destination").id, {focused: true});
  popup.state = "minimized";
  await h.open();
  assert.deepEqual(h.popups(), [popup]);
  assert.equal(h.focused().id, popup.id);
  assert.equal(popup.state, "normal");
});

test("a screen restored with the browser session is focused, and other popup windows are left alone", async () => {
  const h = harness();
  const restored = await h.browser.windows.create({url: SCREEN, type: "popup"});
  const other = await h.browser.windows.create({url: "moz-extension://other/options.html", type: "popup"});
  await h.open();
  assert.deepEqual(
    h.popups().map(win => win.id),
    [restored.id, other.id],
  );
  assert.equal(h.focused().id, restored.id);
});

test("closing the window while it loads, when Firefox never settles windows.create, does not block it", async () => {
  const h = harness();
  const id = await h.prepare();
  const {create} = h.browser.windows;
  let loading;
  const opened = new Promise(resolve => {
    loading = resolve;
  });
  h.browser.windows.create = async options => {
    loading(await create(options));
    return new Promise(() => {});
  };
  const first = h.open();
  const {id: closedId} = await opened;
  await h.browser.windows.remove(closedId);
  h.events.windows.onRemoved.fire(closedId);
  assert.equal(await first, "");
  assert.equal(h.popups().length, 0);

  h.browser.windows.create = create;
  await h.open();
  assert.equal(h.popups().length, 1);
  assert.equal((await h.approve(id)).ok, true);
});

// Runs the opening timeout on demand. Firefox gives no sign of what happened to the window.
function stalled() {
  const timers = new Set();
  const h = harness({
    globals: {
      setTimeout: (callback, ms) => {
        // The background's auto-save has a timer of its own.
        if (ms === 500) return setTimeout(callback, ms);
        timers.add(callback);
        return callback;
      },
      clearTimeout: callback => timers.delete(callback),
    },
  });
  return {
    ...h,
    async expire() {
      for (let i = 0; i < 20 && !timers.size; i++) await new Promise(resolve => setImmediate(resolve));
      assert.equal(timers.size, 1);
      for (const callback of timers) callback();
    },
  };
}

test("a window that never opens is reported, the next try works, and a late first window is closed", async () => {
  const h = stalled();
  const {create} = h.browser.windows;
  let release;
  h.browser.windows.create = options =>
    new Promise(resolve => {
      release = () => create(options).then(resolve);
    });
  const first = h.open();
  await h.expire();
  assert.equal(await first, "The approval screen did not open. Try again.");

  h.browser.windows.create = create;
  assert.equal(await h.open(), "");
  const [popup] = h.popups();
  await release();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(h.popups(), [popup]);
});

test("a window that is open but slow to load is reused", async () => {
  const h = stalled();
  const {create} = h.browser.windows;
  h.browser.windows.create = async options => {
    const win = await create(options);
    for (const item of h.tabs.values()) if (item.windowId === win.id) item.url = "about:blank";
    return new Promise(() => {});
  };
  const first = h.open();
  await h.expire();
  assert.equal(await first, "");
  assert.equal(await h.open(), "");
  assert.equal(h.popups().length, 1);
});

test("the window is never a context, a listed window, or a source of tabs", async () => {
  const h = harness({live: ["source"]});
  const before = await h.request("context.list");
  await h.open();
  const [popup] = h.popups();
  assert.deepEqual(await h.request("context.list"), before);
  assert.deepEqual(
    (await h.request("window.list")).result.map(win => win.contextId),
    ["source"],
  );
  const params = {windowId: h.contextWindow("source").id, all: true, includeUnnamed: true};
  const listed = (await h.request("palette.tabs", params)).result;
  assert.equal(
    listed.some(item => item.url.startsWith(url(""))),
    false,
  );
  for (const method of ["context.bind", "context.park"]) {
    assert.equal((await h.request(method, {windowId: popup.id, name: "Approvals"})).code, "windowNotFound");
  }
  const [{id: tabId}] = (await h.request("tree.get", {windowId: popup.id})).result;
  const move = await h.request("tab.move", {windowId: popup.id, contextId: "destination", tabIds: [tabId]});
  assert.equal(move.code, "sourceWindowNotFound");

  assert.equal((await h.request("context.park", {windowId: h.contextWindow("source").id})).ok, true);
  assert.deepEqual(
    [...h.windows.values()].map(win => win.type),
    ["popup", "normal"],
    "parking the last context still leaves a browser window",
  );
});

test("Settings opened as a tab after the request ends it, so a new request can be approved (#89)", async () => {
  const h = harness();
  const id = await h.prepare();
  const added = await h.browser.tabs.create({windowId: h.contextWindow("source").id, url: url("options.html")});
  assert.match((await h.approve(id)).error, /Tabs changed in "Sandboxes"/);
  assert.equal(h.storage["actionAccess.v1"].state, "rejected");
  assert.equal((await h.approve(id)).ok, false);
  await h.browser.tabs.remove(added.id);
  const next = await h.prepare();
  await h.open();
  assert.equal((await h.approve(next)).ok, true);
});

test("opening the approval screen approves nothing, also from the event log, and expiry still applies", async () => {
  const h = harness();
  const id = await h.prepare();
  assert.equal((await h.message("events.html", {approvalScreen: "open", actionSettings: "approve", id})).ok, true);
  assert.equal(h.popups().length, 1);
  assert.equal((await h.message("events.html", {actionSettings: "approve", id})).code, "eventLogReadOnly");
  assert.equal(h.storage["actionAccess.v1"].state, "pending");
  h.clock.advance(10 * 60 * 1000 + 1);
  await h.open();
  assert.equal((await h.approve(id)).code, "requestExpired");
});

test("the approval screen opens while an action holds the mutation queue", async () => {
  const h = harness();
  let release;
  h.sandbox.held = new Promise(resolve => {
    release = resolve;
  });
  const running = h.run("serialize(() => held)");
  await h.open();
  assert.equal(h.popups().length, 1);
  release();
  await running;
});

test("Firefox forgets a closed approval screen and no other closed window or tab", async () => {
  const h = harness();
  const closedWindow = (sessionId, ...urls) => ({window: {sessionId, tabs: urls.map(address => ({url: address}))}});
  const others = [
    closedWindow("1", "https://example.com/"),
    closedWindow("2", SCREEN, "https://example.com/"),
    closedWindow("3", url("options.html")),
    {tab: {sessionId: "4", url: SCREEN}},
  ];
  for (const entry of [...others, closedWindow("5", SCREEN)]) {
    h.recentlyClosed.unshift(entry);
    h.events.sessions.onChanged.fire();
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.deepEqual(h.recentlyClosed, others.reverse());
});

test("Review pending actions never navigates the event log's tab or opens another", async () => {
  const messages = [];
  const elements = new Map();
  const element = id => elements.get(id) ?? elements.set(id, {replaceChildren() {}}).get(id);
  const sandbox = pageContext({
    document: {getElementById: element},
    browser: {
      runtime: {
        sendMessage: async message => {
          if (message.actionSettings) return {ok: true, result: []};
          messages.push(message);
          return messages.length < 4 ? {ok: true} : {ok: false, error: "Not opened"};
        },
      },
      storage: {onChanged: {addListener() {}}},
    },
    clearTimeout() {},
  });
  vm.runInContext(source("events.js"), sandbox);
  await new Promise(resolve => setImmediate(resolve));
  const link = element("events-review");
  const press = async (handler, event) => {
    let prevented = false;
    await link[handler]({
      ...event,
      preventDefault: () => {
        prevented = true;
      },
    });
    return prevented;
  };
  assert.equal(await press("onclick", {button: 0}), true);
  assert.equal(await press("onclick", {button: 0, ctrlKey: true}), true);
  assert.equal(await press("onauxclick", {button: 1}), true);
  assert.equal(await press("onauxclick", {button: 2}), false);
  assert.equal(messages.length, 3);
  await press("onclick", {button: 0});
  assert.equal(element("events-status").textContent, "Not opened");
});
