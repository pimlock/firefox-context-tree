"use strict";

// Settings, the event log, and analytics open in one popup window that belongs to no context, so opening
// the approval screen cannot change the tabs of an action request.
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

function harness({live = ["source", "destination"], focus = "source"} = {}) {
  const firefox = createFirefox({
    live,
    contexts: {
      source: {id: "source", name: "Sandboxes", tabs: [tab("parent"), tab("child", "parent")]},
      destination: {id: "destination", name: "Research", tabs: [tab("paper")]},
    },
  });
  const background = loadBackground(firefox);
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
    approve: id => background.message("options.html#action-heading", {actionSettings: "approve", id}),
    execute: id => background.socket("action.execute", {id, token}),
    // Runs a command the way the palette does, in the focused window.
    async palette(id) {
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
            openOptionsPage: () => firefox.browser.tabs.create({url: url("options.html")}),
          },
        },
      });
      vm.runInContext(source("tab-actions.js"), sandbox);
      const script = source("contexts.js");
      vm.runInContext(script.slice(0, script.indexOf("// ---------- Steps ----------")), sandbox);
      await vm.runInContext(`commandEntries().find(entry => entry.id === ${JSON.stringify(id)}).run()`, sandbox);
      assert.equal(elements.get("status").textContent, "");
    },
  };
}

for (const command of ["approve-action", "settings", "read-only-access", "action-event-log", "action-analytics"]) {
  for (const focus of ["source", "destination"]) {
    test(`a batch can be approved and executed after ${command} runs in its ${focus} window`, async () => {
      const h = harness({focus});
      const id = await h.prepare();
      await h.palette(command);
      const approved = await h.approve(id);
      assert.equal(approved.ok, true, approved.error);
      await h.palette(command);
      const executed = await h.execute(id);
      assert.equal(executed.result?.state, "succeeded", executed.error ?? executed.result?.error);
      assert.deepEqual(h.contextTabs("destination"), [
        "https://example.com/paper",
        "https://example.com/parent",
        "https://example.com/child",
      ]);
    });
  }
}

test("a real change while the approval screen is open is rejected, before approval and before execution", async () => {
  for (const approveFirst of [false, true]) {
    const h = harness();
    const id = await h.prepare();
    await h.palette("approve-action");
    if (approveFirst) assert.equal((await h.approve(id)).ok, true);
    await h.browser.tabs.create({windowId: h.contextWindow("destination").id, url: "https://example.com/new"});
    const reply = approveFirst ? await h.execute(id) : await h.approve(id);
    assert.equal(reply.ok, false);
    assert.match(reply.error, /Tabs changed in "Research"/);
    assert.equal(h.contextTabs("source").length, 2);
  }
});

test("opening the approval screen again reuses its window, from any context and any of its pages", async () => {
  const h = harness();
  const {create} = h.browser.windows;
  h.browser.windows.create = async options => {
    const win = await create(options);
    for (const item of h.tabs.values()) if (item.windowId === win.id) item.url = "about:blank";
    return win;
  };
  await Promise.all([h.palette("approve-action"), h.palette("approve-action")]);
  assert.equal(h.popups().length, 1);
  const [popup] = h.popups();
  assert.equal(h.focused().id, popup.id);
  for (const [command, path] of [
    ["action-event-log", "events.html"],
    ["action-analytics", "analytics.html"],
    ["read-only-access", "options.html#review-heading"],
    ["settings", "options.html"],
    ["approve-action", "options.html#action-heading"],
  ]) {
    await h.browser.windows.update(h.contextWindow("destination").id, {focused: true});
    popup.state = "minimized";
    await h.palette(command);
    assert.deepEqual(
      h.windowTabs(popup.id).map(item => item.url),
      [url(path)],
    );
    assert.equal(h.popups().length, 1);
    assert.equal(h.focused().id, popup.id);
    assert.equal(popup.state, "normal");
  }
});

test("a window restored with the browser session is reused", async () => {
  const h = harness();
  const restored = await h.browser.windows.create({url: url("events.html"), type: "popup"});
  await h.palette("approve-action");
  assert.deepEqual(
    h.popups().map(win => win.id),
    [restored.id],
  );
});

test("another extension's popup window is left alone", async () => {
  const h = harness();
  const other = await h.browser.windows.create({url: "moz-extension://other/options.html", type: "popup"});
  await h.palette("approve-action");
  assert.equal(h.popups().length, 2);
  assert.equal(h.windowTabs(other.id)[0].url, "moz-extension://other/options.html");
});

test("closing the window before approving keeps the request, and the screen opens again", async () => {
  const h = harness();
  const id = await h.prepare();
  await h.palette("approve-action");
  await h.browser.windows.remove(h.popups()[0].id);
  assert.equal((await h.execute(id)).ok, false);

  await h.palette("approve-action");
  const [closing] = h.popups();
  const {update} = h.browser.tabs;
  h.browser.tabs.update = async (...args) => {
    h.browser.tabs.update = update;
    await h.browser.windows.remove(closing.id);
    return update(...args);
  };
  await h.palette("approve-action");
  assert.equal(h.popups().length, 1);
  assert.notEqual(h.popups()[0].id, closing.id);
  assert.equal((await h.approve(id)).ok, true);
  assert.equal((await h.execute(id)).result.state, "succeeded");
});

test("the window is never a context, a listed window, or a source of tabs", async () => {
  const h = harness({live: ["source"]});
  const before = await h.request("context.list");
  await h.palette("approve-action");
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
  assert.equal(h.storage["contexts.v1"].source.tabs.length, 2);
});

test("Settings open as a tab of an affected context counts like any other tab", async () => {
  const settingsTab = async h => {
    const created = await h.browser.tabs.create({
      windowId: h.contextWindow("source").id,
      url: url("options.html"),
      index: 2,
    });
    h.events.tabs.onCreated.fire(created);
    await h.idle();
    return created;
  };

  const before = harness();
  await settingsTab(before);
  const included = await before.prepare();
  await before.palette("approve-action");
  assert.equal((await before.approve(included)).ok, true);
  assert.equal((await before.execute(included)).result.state, "succeeded");
  assert.equal(before.contextTabs("destination").at(-1), url("options.html"));

  const after = harness();
  const id = await after.prepare();
  const added = await settingsTab(after);
  assert.match((await after.approve(id)).error, /Tabs changed in "Sandboxes"/);
  await after.browser.tabs.remove(added.id);
  await after.palette("approve-action");
  assert.equal((await after.approve(id)).ok, true);

  const [moved] = after.windowTabs(after.popups()[0].id);
  await after.browser.tabs.move(moved.id, {windowId: after.contextWindow("source").id, index: -1});
  assert.match((await after.execute(id)).error, /Tabs changed in "Sandboxes"/);
});

test("opening the approval screen approves nothing, and an expired request stays expired", async () => {
  const h = harness();
  const id = await h.prepare();
  await h.palette("approve-action");
  assert.equal(h.storage["actionAccess.v1"].state, "pending");
  assert.equal((await h.execute(id)).ok, false);
  h.clock.advance(10 * 60 * 1000 + 1);
  await h.palette("approve-action");
  assert.equal((await h.approve(id)).code, "requestExpired");
});

test("only Context Tree's settings pages open, and the event log can ask but still cannot approve", async () => {
  const h = harness();
  const id = await h.prepare();
  for (const path of ["https://example.com/", "group.html", "../options.html", "options.html?x=1", true]) {
    assert.equal((await h.message("options.html", {settingsWindow: path})).ok, false);
  }
  assert.equal(h.popups().length, 0);
  const request = {settingsWindow: "options.html#action-heading", actionSettings: "approve", id};
  assert.equal((await h.message("events.html", request)).ok, true);
  assert.equal(h.popups().length, 1);
  assert.equal((await h.message("events.html", {actionSettings: "approve", id})).code, "eventLogReadOnly");
  assert.equal(h.storage["actionAccess.v1"].state, "pending");
});

test("the approval screen opens while an action holds the mutation queue", async () => {
  const h = harness();
  let release;
  h.sandbox.held = new Promise(resolve => {
    release = resolve;
  });
  const running = h.run("serialize(() => held)");
  await h.palette("settings");
  assert.equal(h.popups().length, 1);
  release();
  await running;
});

test("links in Settings, the event log, and analytics never navigate their tab or add one", () => {
  const opened = [];
  const calls = [];
  let click;
  const section = {scrollIntoView: () => calls.push("scroll"), focus: () => calls.push("focus")};
  const sandbox = pageContext({
    document: {
      addEventListener: (_type, listener) => {
        click = listener;
      },
      getElementById: id => (id === "action-heading" ? section : null),
    },
    browser: {
      runtime: {
        sendMessage: async message => {
          opened.push(message.settingsWindow);
          return {ok: true};
        },
      },
    },
  });
  vm.runInContext(source("settings-links.js"), sandbox);
  const follow = (href, keys = {}) => {
    let prevented = false;
    click({
      ...keys,
      target: {closest: () => ({getAttribute: () => href})},
      preventDefault: () => {
        prevented = true;
      },
    });
    return prevented;
  };
  assert.equal(follow("#action-heading"), true);
  assert.deepEqual(calls, ["scroll", "focus"]);
  assert.equal(follow("options.html#action-heading"), true);
  assert.equal(follow("events.html", {ctrlKey: true}), false);
  assert.deepEqual(opened, ["options.html#action-heading"]);

  for (const page of ["options.html", "events.html", "analytics.html"]) {
    const html = source(page);
    assert.match(html, /<script src="settings-links.js" defer>/);
    for (const [, href] of html.matchAll(/<a [^>]*href="([^"]+)"/g)) {
      if (href.startsWith("#")) assert.ok(html.includes(`id="${href.slice(1)}"`), href);
      else assert.match(href, /^(options|events|analytics)\.html(#|$)/);
    }
  }
});
