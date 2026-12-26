"use strict";

// Batches that connected tools ask for: the saved tabs that approving loses (#312), a move into a parked context whose
// page is slow (#282), and a tab that closes while it moves (#261).

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {createFirefox, loadBackground, settle, tab} = require("./helpers/firefox");
const {connectHost} = require("./helpers/native");

const ALL = {allContexts: true, contextIds: [], notes: true, parked: true, write: true};
const context = (id, name, ids) => ({
  id,
  name,
  tabs: ids.map((tabId, index) => tab(tabId, null, {active: index === 0})),
});

async function harness({live = ["work"], ...lists} = {}) {
  const names = {work: "Work", trip: "Trip", home: "Home"};
  const ids = {work: ["w1", "w2", "w3"], trip: ["t1", "t2"], home: ["h1"], ...lists};
  const firefox = createFirefox({
    live,
    contexts: Object.fromEntries(Object.keys(names).map(id => [id, context(id, names[id], ids[id])])),
  });
  const background = loadBackground(firefox);
  await background.idle();
  await settle();
  const host = await connectHost(firefox, background);
  const settings = (apiSettings, params = {}) => background.message("options.html", {apiSettings, ...params});
  const client = host.client("Agent", {write: true});
  await client.pair();
  const [{id: clientId}] = (await settings("status")).result.clients;
  await settings("approve-pairing", {clientId, scopes: ALL, autoApprove: []});
  let keys = 0;
  const submit = async (...operations) => {
    const idempotencyKey = String(++keys).padStart(32, "0");
    const reply = await client.call("action.submit", {operations, idempotencyKey});
    assert.equal(reply.ok, true, JSON.stringify(reply));
    return reply.result;
  };
  const native = id => [...firefox.tabs.values()].find(item => item.metadata?.id === id);
  const windowOf = id => [...firefox.windows.values()].find(win => win.contextId === id)?.id;
  return {
    firefox,
    background,
    settings,
    client,
    submit,
    native,
    windowOf,
    saved: id => firefox.storage["contexts.v1"][id].tabs.map(node => node.id),
    openIds: id => firefox.windowTabs(windowOf(id)).map(item => item.metadata?.id),
    // Closes a tab by hand: the context keeps it saved.
    closeByHand: id => firefox.browser.tabs.remove(native(id).id),
    lost: async () =>
      (await settings("status")).result.actions[0].lost.map(({name, tabs, unlisted}) => [name, tabs, unlisted]),
    approve: ({actionId}) => settings("approve-action", {actionId}),
  };
}

const closeAll = name => ({type: "close", context: name, all: true});
const close = (name, ...tabIds) => ({type: "close", context: name, tabIds});
const move = (source, destination, ...tabIds) => ({type: "move", source, destination, tabIds});

test("a close that empties a context tells how many saved tabs are lost, also those that aren't open (#312)", async () => {
  const h = await harness();
  await h.closeByHand("w3");
  const batch = await h.submit(closeAll("Work"));
  assert.deepEqual(await h.lost(), [["Work", 3, 1]]);
  assert.equal((await h.approve(batch)).result.state, "succeeded");
  assert.deepEqual(h.saved("work"), []);
});

for (const [isCurrent, closesOther] of [
  [true, false],
  [false, false],
  [true, true],
  [false, true],
]) {
  const which = isCurrent ? "current" : "older";
  const how = closesOther ? ", also when that one closes right after the first save" : "";
  test(`moving all tabs out of the ${which} one of a context's two windows keeps the other window's tabs saved${how} (#424)`, async () => {
    const h = await harness();
    const {firefox} = h;
    const others = ["x1", "x2"].map(id => tab(id, null, {note: `Note ${id}`, active: id === "x1"}));
    const {windowId: other} = firefox.openWindow(
      others.map(node => ({url: node.url, title: node.title, active: node.active, metadata: node})),
      {contextId: "work"},
    );
    // The window that is saved last is the current one.
    await h.background.request("context.save", {windowId: isCurrent ? h.windowOf("work") : other});
    // Both windows' tabs are saved, as auto-saves leave them.
    const main = ["w1", "w2", "w3"].map(id => tab(id));
    firefox.storage["contexts.v1"].work.tabs = [...main, ...others.map(node => ({...node, active: false}))];
    const saves = [];
    const {set} = firefox.browser.storage.local;
    firefox.browser.storage.local.set = async values => {
      if (values["contexts.v1"]) saves.push(structuredClone(values["contexts.v1"].work.tabs));
      await set(values);
      if (closesOther && saves.length === 1) {
        await firefox.browser.tabs.remove(firefox.windowTabs(other).map(item => item.id));
      }
    };
    const batch = await h.submit(move("Work", "Home", "w1", "w2", "w3"));
    const reply = await h.approve(batch);
    assert.equal(reply.result?.state, "succeeded", JSON.stringify(reply));
    await h.background.idle();
    for (const tabs of saves) {
      for (const {id, note} of others) assert.equal(tabs.find(node => node.id === id)?.note, note, `${id} is saved`);
      assert.ok(!tabs.some(({url}) => url === "about:blank"), "no blank tab is saved");
    }
    assert.deepEqual(h.saved("work").sort(), ["x1", "x2"], "nothing else is saved, also no blank tab");
    assert.deepEqual(h.saved("home"), ["h1", "w1", "w2", "w3"]);
    assert.equal(h.windowOf("work"), closesOther ? undefined : other, "the emptied window is closed");
  });
}

for (const closesAt of [0, 1, 2, 3]) {
  const how = closesAt ? `, also when that one closes after save ${closesAt}` : "";
  test(`moving all tabs out of an older window keeps their copies in the current one saved${how} (#403, #424)`, async () => {
    const h = await harness();
    const {firefox} = h;
    const older = h.windowOf("work");
    firefox.windows.get(older).values.contextWindow = ["older"];
    const copies = ["w1", "w2", "w3"].map(id => tab(id, null, {note: `Note ${id}`, active: id === "w1"}));
    const {windowId: current} = firefox.openWindow(
      copies.map(node => ({url: node.url, title: node.title, active: node.active, metadata: node})),
      {contextId: "work"},
    );
    await h.background.request("context.save", {windowId: current});
    let saves = 0;
    const {set} = firefox.browser.storage.local;
    firefox.browser.storage.local.set = async values => {
      await set(values);
      if (values["contexts.v1"] && ++saves === closesAt) {
        await firefox.browser.tabs.remove(firefox.windowTabs(current).map(item => item.id));
      }
    };
    const batch = await h.submit(move("Work", "Home", "w1", "w2", "w3"));
    const reply = await h.approve(batch);
    await h.background.idle();
    assert.equal(firefox.windows.has(older), false, JSON.stringify(reply));
    // Closed before the tabs move, the other window has no copies any more. The tabs then leave, with their notes.
    const {tabs} = firefox.storage["contexts.v1"][closesAt === 1 ? "home" : "work"];
    assert.deepEqual(
      tabs.filter(({id}) => id !== "h1").map(({id, note}) => [id, note]),
      copies.map(({id, note}) => [id, note]),
    );
    assert.deepEqual(h.saved("home"), ["h1", "w1", "w2", "w3"]);
  });
}

test("moving one tab of a split view asks to move both (#410)", async () => {
  const h = await harness();
  h.firefox.split(h.native("w1").id, h.native("w2").id);
  const batch = await h.submit(move("Work", "Trip", "w2"));
  const [action] = (await h.settings("status")).result.actions;
  assert.deepEqual(
    action.steps[0].tabs.map(({id}) => id),
    ["w1", "w2"],
  );
  assert.equal((await h.approve(batch)).result.state, "succeeded");
  assert.deepEqual(h.saved("work"), ["w3"]);
  assert.deepEqual(h.saved("trip"), ["t1", "t2", "w1", "w2"]);
});

test("a tab that joins a split view while a parked context opens does not take the other one along (#410)", async () => {
  const h = await harness();
  const batch = await h.submit(move("Work", "Trip", "w2"));
  const {create} = h.firefox.browser.windows;
  h.firefox.browser.windows.create = async options => {
    const win = await create(options);
    if (!h.native("w2").splitViewId) h.firefox.split(h.native("w2").id, h.native("w3").id);
    return win;
  };
  assert.notEqual((await h.approve(batch)).result?.state, "succeeded");
  assert.deepEqual(h.openIds("work"), ["w1", "w2", "w3"]);
  assert.deepEqual(h.saved("trip"), ["t1", "t2"]);
});

test("a move cannot take along a tab of a split view that the tool cannot read (#410)", async () => {
  const h = await harness();
  h.firefox.split(h.native("w1").id, h.native("w2").id);
  h.native("w1").url = "file:///private.txt";
  const operations = [move("Work", "Trip", "w2")];
  const reply = await h.client.call("action.submit", {operations, idempotencyKey: "f".repeat(32)});
  assert.equal(reply.error?.code, "conflict");
  assert.deepEqual(h.openIds("work"), ["w1", "w2", "w3"]);
});

test("a move stops when its tab came into a split view after the approval was asked for (#410)", async () => {
  const h = await harness();
  const batch = await h.submit(move("Work", "Trip", "w2"));
  h.firefox.split(h.native("w2").id, h.native("w3").id);
  assert.notEqual((await h.approve(batch)).result?.state, "succeeded");
  assert.deepEqual(h.openIds("work"), ["w1", "w2", "w3"]);
  assert.deepEqual(h.saved("trip"), ["t1", "t2"]);
});

const plans = {
  "a parked context lists every tab": {
    operations: [closeAll("Trip")],
    lost: [["Trip", 2, 0]],
    left: {trip: []},
  },
  "tabs moved away first are kept": {
    operations: [move("Work", "Trip", "w1"), closeAll("Work")],
    lost: [["Work", 2, 1]],
    left: {work: [], trip: ["t1", "t2", "w1"]},
  },
  "closing in steps counts as closing at once": {
    operations: [close("Work", "w1"), {type: "note", context: "Trip", note: "x"}, close("Work", "w2")],
    lost: [["Work", 3, 1]],
    left: {work: []},
  },
  "a move that empties the context loses the tabs that weren't open": {
    operations: [move("Work", "Trip", "w1", "w2")],
    lost: [["Work", 1, 1]],
    left: {work: [], trip: ["t1", "t2", "w1", "w2"]},
  },
  "a context filled again has still lost its tabs": {
    operations: [closeAll("Work"), move("Trip", "Work", "t1")],
    lost: [["Work", 3, 1]],
    left: {work: ["t1"], trip: ["t2"]},
  },
  "several contexts each have a number, and a tab moved between them is counted once": {
    operations: [move("Trip", "Work", "t1"), closeAll("Work"), closeAll("Trip")],
    lost: [
      ["Work", 3, 1],
      ["Trip", 2, 0],
    ],
    left: {work: [], trip: []},
  },
  "a tab that came from a context that keeps others is counted where it closes": {
    operations: [move("Trip", "Work", "t1"), closeAll("Work")],
    lost: [["Work", 4, 1]],
    left: {work: [], trip: ["t2"]},
  },
  "closing some tabs, or archiving, says nothing": {
    operations: [close("Work", "w1"), {type: "archive", context: "Trip"}],
    lost: [],
    left: {work: ["w2", "w3"]},
  },
};
for (const [name, {operations, lost, left}] of Object.entries(plans)) {
  test(`the number of lost tabs is right for the whole batch: ${name} (#312)`, async () => {
    const h = await harness();
    await h.closeByHand("w3");
    const before = new Set(Object.values(h.firefox.storage["contexts.v1"]).flatMap(({tabs}) => tabs.map(({id}) => id)));
    const batch = await h.submit(...operations);
    assert.deepEqual(await h.lost(), lost);
    const reply = await h.approve(batch);
    assert.equal(reply.result?.state, "succeeded", JSON.stringify(reply));
    for (const [id, tabs] of Object.entries(left)) assert.deepEqual(h.saved(id), tabs);
    const after = new Set(
      ["contexts.v1", "archivedContexts.v1"].flatMap(key =>
        Object.values(h.firefox.storage[key] ?? {}).flatMap(({tabs}) => tabs.map(({id}) => id)),
      ),
    );
    if (lost.length) {
      assert.equal(
        [...before].filter(id => !after.has(id)).length,
        lost.reduce((sum, [, tabs]) => sum + tabs, 0),
        "what really went",
      );
    }
  });
}

for (const [name, operations, left] of [
  ["a closed tab, which leaves the context itself", [close("Work", "w1")], ["w2", "w3"]],
  ["a tab's note", [{type: "note", context: "Work", tabId: "w2", note: "x"}], ["w1", "w2", "w3"]],
  ["the context's note", [{type: "note", context: "Work", note: "x"}], ["w1", "w2", "w3"]],
  ["another parent", [{type: "reparent", context: "Work", tabId: "w2", parentId: "w1"}], ["w1", "w2", "w3"]],
  ["a tab moved out", [move("Work", "Trip", "w1")], ["w2", "w3"]],
  ["a tab moved in", [move("Trip", "Work", "t1")], ["w1", "w2", "w3", "t1"]],
]) {
  test(`a tool's change keeps the saved tabs that aren't open: ${name} (#362)`, async () => {
    const h = await harness();
    await h.closeByHand("w3");
    const kept = h.firefox.storage["contexts.v1"].work.tabs[2];
    const batch = await h.submit(...operations);
    assert.deepEqual(await h.lost(), [], "the card has nothing to warn about");
    const reply = await h.approve(batch);
    assert.equal(reply.result?.state, "succeeded", JSON.stringify(reply));
    assert.deepEqual([...h.saved("work")].sort(), [...left].sort());
    const {tabs} = h.firefox.storage["contexts.v1"].work;
    assert.deepEqual(
      tabs.find(({id}) => id === "w3"),
      kept,
    );
  });
}

test("a tool's change in a window that is older than its context saves only that change (#362)", async () => {
  const h = await harness({live: ["work", "home"]});
  const work = () => h.firefox.storage["contexts.v1"].work;
  await h.background.idle();
  // Another save since, as after the context was open in another window.
  Object.assign(work().tabs[0], {note: "Newer", label: "Newer", title: "Newer"});
  work().tabs[1].parentId = null;
  work().savedAt = "2030-01-01T00:00:00.000Z";
  work().window = {name: "another window", savedAt: "2030-01-01T00:00:00.000Z"};
  h.background.run("savedWindows.clear(); sourceTabs.clear()");
  h.firefox.windows.get(h.windowOf("work")).values.contextWindow = ["this window"];
  const before = structuredClone(work().tabs);
  const batch = await h.submit(
    {type: "note", context: "Work", tabId: "w3", note: "Tool"},
    {type: "reparent", context: "Work", tabId: "w3", parentId: "w1"},
    close("Work", "w2"),
  );
  assert.equal((await h.approve(batch)).result.state, "succeeded");
  assert.deepEqual(work().tabs, [before[0], {...before[2], note: "Tool", parentId: "w1"}]);
});

test("the event log says how many saved tabs that weren't open a batch removed (#368)", async () => {
  const h = await harness({trip: ["t1", "t2"], home: ["h1", "w3"]});
  for (const id of ["w2", "w3"]) await h.closeByHand(id);
  const log = async () => (await h.background.message("events.html", {actionSettings: "history"})).result;
  const batch = await h.submit(closeAll("Work"), closeAll("Trip"));
  assert.equal((await h.approve(batch)).result.state, "succeeded");
  const entry = (await log()).find(({id}) => id === batch.actionId);
  assert.equal(entry.droppedTabs, 1, "not the listed ones, nor one that another context has");
  assert.equal(JSON.stringify(entry).includes("example.com"), false);
});

test("a saved tab that is open in another window, or saved in another context, is not lost (#312)", async () => {
  const h = await harness({work: ["w1", "w2", "w3"], home: ["h1", "w2"]});
  await h.closeByHand("w2");
  await h.closeByHand("w3");
  h.firefox.openWindow([{url: "https://example.com/w3", metadata: tab("w3")}]);
  await h.submit(closeAll("Work"));
  assert.deepEqual(await h.lost(), [["Work", 1, 0]]);
});

test("approving is refused when the number of lost tabs changed since the card was made (#312)", async () => {
  const h = await harness();
  await h.closeByHand("w3");
  const batch = await h.submit(close("Work", "w1", "w2"));
  assert.deepEqual(await h.lost(), [["Work", 3, 1]]);
  // A new tab keeps the context from being emptied.
  await h.firefox.browser.tabs.create({windowId: h.windowOf("work"), url: "https://example.com/new", active: false});
  const refused = await h.approve(batch);
  assert.deepEqual([refused.code, refused.params], ["tabsChangedIn", ["Work"]]);
  assert.deepEqual(h.openIds("work").slice(0, 2), ["w1", "w2"], "nothing closed");
  const {result} = await h.client.call("action.get", {actionId: batch.actionId});
  assert.deepEqual([result.state, result.error.code], ["rejected", "stale_snapshot"]);
  assert.equal(result.error.details.contexts[0].id, "work");
});

test("approving is refused when more saved tabs than the card says would be lost (#312)", async () => {
  const h = await harness();
  const batch = await h.submit(close("Work", "w1", "w2", "w3"));
  assert.deepEqual(await h.lost(), [["Work", 3, 0]]);
  h.firefox.storage["contexts.v1"].work.tabs.push(tab("w4"));
  const refused = await h.approve(batch);
  assert.equal(refused.code, "tabsChangedIn");
  assert.deepEqual(h.saved("work"), ["w1", "w2", "w3", "w4"]);
});

test("saving a context while a batch waits does not refuse it for tabs that the card lists (#312)", async () => {
  const h = await harness();
  const windowId = h.windowOf("work");
  const url = "https://example.com/new";
  await h.firefox.browser.tabs.create({windowId, url, active: false});
  const batch = await h.submit(closeAll("Work"));
  assert.deepEqual(await h.lost(), [["Work", 3, 0]]);
  assert.equal((await h.background.request("context.save", {windowId})).ok, true);
  assert.equal(h.saved("work").length, 4);
  const reply = await h.approve(batch);
  assert.equal(reply.result?.state, "succeeded", JSON.stringify(reply));
  assert.deepEqual(h.saved("work"), []);
});

test("a pending reply tells the client nothing about saved tabs it cannot read (#312)", async () => {
  const h = await harness();
  await h.closeByHand("w3");
  const reply = await h.submit(closeAll("Work"));
  assert.deepEqual(Object.keys(reply).sort(), [
    "actionId",
    "approval",
    "code",
    "executed",
    "expiresAt",
    "next",
    "state",
  ]);
});

// Firefox shows about:blank for a loaded tab until its site answers.
function slowSites(h, answers = () => false) {
  const {tabs} = h.firefox.browser;
  const create = tabs.create;
  tabs.create = async options => {
    const created = await create(options);
    if (options.discarded || !/^http/.test(options.url ?? "")) return created;
    const item = h.firefox.tabs.get(created.id);
    Object.assign(item, {url: "about:blank", status: "loading", title: options.url.replace("https://", "")});
    if (answers(options)) {
      setTimeout(() => {
        Object.assign(item, {url: options.url, status: "complete"});
        h.firefox.events.tabs.onUpdated.fire(item.id, {url: item.url}, item);
      });
    }
    return structuredClone(item);
  };
}

for (const [name, answers] of Object.entries({never: () => false, "while the move runs": () => true})) {
  test(`a move opens a parked context whose selected page answers ${name} (#282)`, async () => {
    const h = await harness();
    slowSites(h, answers);
    const before = structuredClone(h.firefox.storage["contexts.v1"].trip.tabs);
    const batch = await h.submit(move("Work", "Trip", "w2"), move("Work", "Trip", "w3"), move("Trip", "Home", "t1"));
    const reply = await h.approve(batch);
    assert.equal(reply.result?.state, "succeeded", JSON.stringify(reply));
    assert.deepEqual(h.saved("trip"), ["t2", "w2", "w3"]);
    assert.deepEqual(h.saved("home"), ["h1", "t1"]);
    assert.deepEqual(h.saved("work"), ["w1"]);
    const moved = h.firefox.storage["contexts.v1"].home.tabs[1];
    assert.deepEqual([moved.url, moved.title], [before[0].url, before[0].title]);
    assert.deepEqual(
      [...h.firefox.windows.values()].map(win => win.contextId),
      ["work"],
      "parked again",
    );
  });
}

// Loaded pages go on to another address: when they open, or once `moment` says so.
function redirects(h, moment) {
  const {tabs} = h.firefox.browser;
  const {create} = tabs;
  const landed = url => `${url}/landed`;
  const go = ({id}) => {
    const item = h.firefox.tabs.get(id);
    if (!item || item.url.endsWith("/landed")) return;
    item.url = landed(item.url);
    h.firefox.events.tabs.onUpdated.fire(item.id, {url: item.url}, item);
  };
  const opened = [];
  const goAll = () => opened.splice(0).forEach(go);
  tabs.create = async options => {
    const created = await create(options);
    if (options.discarded || !/^http/.test(options.url ?? "")) return created;
    const item = h.firefox.tabs.get(created.id);
    opened.push(item);
    if (moment === "at once") goAll();
    return structuredClone(item);
  };
  if (moment === "once the tab was moved") {
    const {move: moveTab} = tabs;
    tabs.move = async (...args) => {
      const result = await moveTab(...args);
      goAll();
      return result;
    };
  }
  if (moment === "as its window closes") {
    // Parking reads the window's tabs once more, after it saved them.
    const {local} = h.firefox.browser.storage;
    const {set} = local;
    let saves = 0;
    local.set = async values => {
      await set.call(local, values);
      if (values["contexts.v1"] && opened.length && ++saves > 2) goAll();
    };
  }
}

for (const moment of ["at once", "once the tab was moved", "as its window closes"]) {
  test(`moves work with a parked context whose selected page goes to another address ${moment} (#369)`, async () => {
    const h = await harness();
    redirects(h, moment);
    const batch = await h.submit(move("Work", "Trip", "w2"), move("Work", "Trip", "w3"), move("Trip", "Home", "t1"));
    const reply = await h.approve(batch);
    assert.equal(reply.result?.state, "succeeded", JSON.stringify(reply));
    assert.deepEqual([h.saved("trip"), h.saved("home"), h.openIds("work")], [["t2", "w2", "w3"], ["h1", "t1"], ["w1"]]);
    assert.equal(
      h.firefox.storage["contexts.v1"].trip.tabs[1].url,
      "https://example.com/w2",
      "a moved tab keeps its own",
    );
    assert.deepEqual([h.windowOf("trip"), h.windowOf("home")], [undefined, undefined], "parked again");

    const out = await harness();
    redirects(out, moment);
    const steps = [move("Trip", "Work", "t1"), {type: "note", context: "Work", tabId: "t1", note: "read"}];
    const outside = await out.approve(await out.submit(...steps, close("Work", "w3")));
    assert.equal(outside.result?.state, "succeeded", JSON.stringify(outside));
    assert.deepEqual([out.openIds("work"), out.saved("trip")], [["w1", "w2", "t1"], ["t2"]]);
    assert.equal(out.windowOf("trip"), undefined);
  });
}

test("a batch stops before a tab whose address changed by itself, and before other tabs than the approved ones (#369)", async () => {
  // Work was open all along, so nobody but its user or its page changed it.
  const h = await harness();
  const {move: moveTab} = h.firefox.browser.tabs;
  h.firefox.browser.tabs.move = async (...args) => {
    const result = await moveTab(...args);
    h.native("w3").url = "https://example.com/elsewhere";
    return result;
  };
  const {result} = await h.approve(await h.submit(move("Work", "Trip", "w2"), close("Work", "w3")));
  assert.deepEqual([result.state, result.completed], ["failed", 1], "the move was made, the close was not");
  assert.match(result.error.message, /Tabs changed during execution/);
  assert.deepEqual(
    [h.openIds("work"), h.saved("trip")],
    [
      ["w1", "w3"],
      ["t1", "t2", "w2"],
    ],
  );

  // Someone opens a tab in the parked context's window while it opens.
  const other = await harness();
  const {create} = other.firefox.browser.tabs;
  let added = false;
  other.firefox.browser.tabs.create = async options => {
    const created = await create(options);
    if (!added && options.discarded) {
      added = true;
      await create({windowId: options.windowId, url: "https://example.com/other", active: false});
    }
    return created;
  };
  const refused = await other.approve(await other.submit(move("Work", "Trip", "w2")));
  assert.equal(refused.result.state, "failed");
  assert.match(refused.result.error.message, /Tabs changed while opening/);
  assert.deepEqual(other.openIds("work"), ["w1", "w2", "w3"]);
});

// Runs `act` once, right after the first tab was moved.
function afterFirstMove(h, act) {
  const {tabs} = h.firefox.browser;
  const {move: moveTab} = tabs;
  let done = false;
  tabs.move = async (...args) => {
    const result = await moveTab(...args);
    if (!done) {
      done = true;
      await act();
    }
    return result;
  };
}

test("a tab is closed only at the address on the card, also one that the batch moved before (#369)", async () => {
  for (const moment of ["at once", "once the tab was moved"]) {
    const h = await harness();
    redirects(h, moment);
    const {result} = await h.approve(await h.submit(move("Trip", "Work", "t1"), close("Work", "t1")));
    assert.deepEqual([result.state, result.completed], ["failed", 1], moment);
    assert.match(result.error.message, /Tabs changed during execution/);
    assert.ok(h.openIds("work").includes("t1"), "nobody approved closing that page");
  }
  // The same for a tab that is parked again, at its new address.
  const parked = await harness();
  redirects(parked, "at once");
  const reply = await parked.approve(await parked.submit(move("Work", "Trip", "w2"), close("Trip", "t1")));
  assert.deepEqual([reply.result.state, reply.result.completed], ["failed", 1]);
  assert.deepEqual(parked.saved("trip"), ["t1", "t2", "w2"]);

  const same = await harness();
  const kept = await same.approve(await same.submit(move("Trip", "Work", "t1"), close("Work", "t1")));
  assert.equal(kept.result.state, "succeeded", "it is closed when its address is the same");
  assert.deepEqual(same.openIds("work"), ["w1", "w2", "w3"]);
});

test("tabs that a step does not name can go to other addresses, and nothing else about them can change (#369)", async () => {
  const batch = [move("Work", "Home", "w1"), {type: "note", context: "Work", tabId: "w3", note: "read"}];
  const run = async change => {
    const h = await harness();
    afterFirstMove(h, () => change(h.native("w2"), h));
    return {h, ...(await h.approve(await h.submit(...batch))).result};
  };
  // As when Firefox selects the neighbour of a moved tab, which then loads and redirects.
  const redirected = await run(tab => (tab.url = "https://example.com/elsewhere"));
  assert.deepEqual([redirected.state, redirected.completed], ["succeeded", 2], JSON.stringify(redirected.error));
  assert.equal(redirected.h.native("w2").url, "https://example.com/elsewhere");
  for (const change of [
    tab => (tab.pinned = true),
    (tab, h) => h.background.call("writeTabNode", tab.id, {...tab.metadata, note: "mine"}),
    (tab, h) => h.background.call("writeTabNode", tab.id, {...tab.metadata, label: "Mine"}),
    (_tab, h) => (h.native("w3").url = "https://example.com/elsewhere"),
  ]) {
    const {state, completed} = await run(change);
    assert.deepEqual([state, completed], ["failed", 1], String(change));
  }
});

test("the check before a step reads each address once, however many tabs the batch opened (#369)", async () => {
  const h = await harness();
  const count = h.background.run(`{
    let reads = 0;
    const tabs = Array.from({length: 1000}, (_, index) => ({id: String(index), url: "https://example.com/" + index}));
    const expected = tabs.map(tab => ({id: tab.id, get url() { reads++; return tab.url; }}));
    const landed = new Map(tabs.map(tab => [tab.id, tab.url]));
    withAddressesOf(expected, tabs, addressMatters({type: "note", tabId: "1"}, landed));
    reads;
  }`);
  assert.equal(count, 1000);
});

test("a step between parked contexts keeps the addresses that they have by then (#369)", async () => {
  const h = await harness();
  redirects(h, "at once");
  const {result} = await h.approve(await h.submit(move("Work", "Trip", "w2"), move("Trip", "Home", "t2")));
  assert.equal(result.state, "succeeded", JSON.stringify(result.error));
  const [first] = h.firefox.storage["contexts.v1"].trip.tabs;
  assert.deepEqual([first.id, first.url], ["t1", "https://example.com/t1/landed"]);
});

test("a close that was made is not called failed when the user opens a tab meanwhile (#369)", async () => {
  for (const [ids, left] of [
    [["w2"], 3],
    [["w1", "w2", "w3"], 1],
  ]) {
    const h = await harness();
    const windowId = h.windowOf("work");
    const {tabs} = h.firefox.browser;
    const {remove} = tabs;
    tabs.remove = async (...args) => {
      await tabs.create({windowId, url: "https://example.com/new", active: false});
      return remove(...args);
    };
    const {result} = await h.approve(await h.submit(close("Work", ...ids)));
    assert.equal(result.state, "succeeded", JSON.stringify(result.error));
    const urls = h.firefox.windowTabs(windowId).map(item => item.url);
    assert.equal(urls.length, left);
    assert.ok(urls.includes("https://example.com/new"));
    const saved = h.firefox.storage["contexts.v1"].work.tabs;
    assert.ok(
      saved.some(({url}) => url === "https://example.com/new"),
      "the user's tab is saved",
    );
    assert.ok(!saved.some(({id}) => ids.includes(id)));
  }
});

test("a close of all open tabs keeps the saved ones that aren't open when the user opens a tab meanwhile (#362)", async () => {
  const h = await harness();
  const windowId = h.windowOf("work");
  const {tabs, storage} = h.firefox.browser;
  const items = h.firefox.storage["contexts.v1"];
  const shut = {...items.work.tabs[0], id: "w0", url: "https://example.com/w0"};
  await storage.local.set({"contexts.v1": {...items, work: {...items.work, tabs: [...items.work.tabs, shut]}}});
  const {remove} = tabs;
  tabs.remove = async (...args) => {
    await tabs.create({windowId, url: "https://example.com/new", active: false});
    return remove(...args);
  };
  const {result} = await h.approve(await h.submit(close("Work", "w1", "w2", "w3")));
  assert.equal(result.state, "succeeded", JSON.stringify(result.error));
  const urls = h.firefox.storage["contexts.v1"].work.tabs.map(tab => tab.url).sort();
  assert.deepEqual(urls, ["https://example.com/new", "https://example.com/w0"]);
});

test("a move that was made is never called failed, whatever its windows do afterwards (#369)", async () => {
  // The parked context's window does not close again, as with a page that asks before it is left.
  const h = await harness();
  const {remove} = h.firefox.browser.windows;
  h.firefox.browser.windows.remove = async id => {
    if (h.firefox.windows.get(id)?.contextId === "trip") throw new Error("Not closed");
    return remove(id);
  };
  const reply = await h.approve(await h.submit(move("Work", "Trip", "w2")));
  assert.equal(reply.result.state, "succeeded", JSON.stringify(reply));
  assert.deepEqual(
    [h.openIds("work"), h.openIds("trip"), h.saved("trip")],
    [
      ["w1", "w3"],
      ["t1", "t2", "w2"],
      ["t1", "t2", "w2"],
    ],
  );

  // The user opens a tab in the window that the move leaves empty: it stays.
  const kept = await harness({work: ["w1"]});
  const {move: moveTab} = kept.firefox.browser.tabs;
  const source = kept.windowOf("work");
  kept.firefox.browser.tabs.move = async (...args) => {
    const result = await moveTab(...args);
    await kept.firefox.browser.tabs.create({windowId: source, url: "https://example.com/new"});
    return result;
  };
  const left = await kept.approve(await kept.submit(move("Work", "Trip", "w1")));
  assert.equal(left.result.state, "succeeded", JSON.stringify(left));
  assert.deepEqual(kept.saved("trip"), ["t1", "t2", "w1"]);
  const urls = kept.firefox.windowTabs(source).map(item => item.url);
  assert.ok(urls.includes("https://example.com/new"), JSON.stringify(urls));
});

test("a move out of a parked context takes its slow selected page into an open one (#282)", async () => {
  const h = await harness();
  slowSites(h);
  const reply = await h.approve(await h.submit(move("Trip", "Work", "t1")));
  assert.equal(reply.result?.state, "succeeded", JSON.stringify(reply));
  assert.deepEqual(h.openIds("work"), ["w1", "w2", "w3", "t1"]);
  assert.deepEqual(h.saved("trip"), ["t2"]);
  assert.equal(h.firefox.storage["contexts.v1"].work.tabs[3].url, "https://example.com/t1");
});

test("a move into a slow parked context that fails puts every tab back, and parks the context again (#282)", async () => {
  const h = await harness();
  slowSites(h);
  const source = h.windowOf("work");
  let moves = 0;
  h.firefox.fault.tabsMove = (_id, windowId) => windowId !== source && ++moves === 2;
  const {result} = await h.approve(await h.submit(move("Work", "Trip", "w1", "w2")));
  assert.equal(result.state, "failed");
  assert.match(result.error.message, /Simulated tabsMove failure/);
  assert.deepEqual(h.openIds("work"), ["w1", "w2", "w3"]);
  assert.deepEqual(
    [h.saved("trip"), h.saved("work")],
    [
      ["t1", "t2"],
      ["w1", "w2", "w3"],
    ],
  );
  assert.equal(h.firefox.storage["contexts.v1"].trip.tabs[0].url, "https://example.com/t1");
  assert.equal(h.windowOf("trip"), undefined);
});

test("a background stopped while a slow parked context is open marks the batch interrupted and repeats nothing (#282)", async () => {
  const h = await harness();
  slowSites(h);
  const batch = await h.submit(move("Work", "Trip", "w2"));
  const {move: nativeMove} = h.firefox.browser.tabs;
  const stopped = new Promise(resolve => {
    h.firefox.browser.tabs.move = async (...args) => {
      await nativeMove(...args);
      resolve();
      return new Promise(() => {});
    };
  });
  void h.approve(batch);
  await stopped;
  h.firefox.browser.tabs.move = nativeMove;
  h.firefox.storage["bridge.v1"] = {enabled: false};
  const restarted = loadBackground(h.firefox);
  await restarted.idle();
  assert.equal(h.firefox.storage["apiActions.v1"][batch.actionId].state, "interrupted");
  assert.deepEqual(
    [h.openIds("work"), h.openIds("trip")],
    [
      ["w1", "w3"],
      ["t1", "t2", "w2"],
    ],
  );
  // The stopped background still listens in this test, so this asks the new one.
  await assert.rejects(restarted.call("approveApiAction", batch.actionId), {code: "cannotApprove"});
});

// Closes tabs by hand at the moment the move's window opens, or right before or after a tab moves.
function closeWhile(h, moment, ids) {
  const {windows, tabs} = h.firefox.browser;
  const run = async () => {
    for (const id of ids) if (h.native(id)) await h.closeByHand(id);
  };
  if (moment === "the window opens") {
    const {create} = windows;
    windows.create = async options => {
      const created = await create(options);
      await run();
      return created;
    };
    return;
  }
  const {move: nativeMove} = tabs;
  tabs.move = async (...args) => {
    tabs.move = nativeMove;
    const result = await nativeMove(...args);
    await run();
    return result;
  };
  h.firefox.fault.tabsMove = id => {
    if (!h.firefox.tabs.has(id)) throw new Error(`Invalid tab ID: ${id}`);
  };
}

for (const moment of ["the window opens", "another tab moves"]) {
  for (const [name, params] of Object.entries({
    "a new context": {newContextName: "New"},
    "a parked context": {contextId: "trip"},
  })) {
    test(`a move to ${name} says that a tab closed while ${moment}, and the others are back (#261)`, async () => {
      const h = await harness({work: ["w1", "w2", "w3", "w4"]});
      const windowId = h.windowOf("work");
      h.firefox.fault.tabsMove = id => {
        if (!h.firefox.tabs.has(id)) throw new Error(`Invalid tab ID: ${id}`);
      };
      closeWhile(h, moment, ["w2"]);
      const reply = await h.background.request("tab.move", {windowId, ...params, tabIds: ["w1", "w2", "w4"]});
      assert.equal(reply.ok, false);
      assert.equal(reply.error, "A tab was closed during the move, so no tabs were moved.");
      assert.equal(reply.code, "moveTabClosed");
      assert.deepEqual(h.openIds("work"), ["w1", "w3", "w4"]);
      assert.deepEqual(h.saved("trip"), ["t1", "t2"]);
      assert.equal(Object.keys(h.firefox.storage["contexts.v1"]).length, 3);
      if (params.newContextName) assert.equal(h.firefox.windows.size, 1);
    });
  }

  test(`a tool's move says that a tab closed while ${moment}, and the others are back (#261)`, async () => {
    const h = await harness();
    const batch = await h.submit(move("Work", "Trip", "w1", "w2"));
    closeWhile(h, moment, ["w2"]);
    const {result} = await h.approve(batch);
    assert.equal(result.state, "failed");
    assert.match(result.error.message, /^A tab was closed during the move, so no tabs were moved\./);
    assert.equal(result.error.code, "stale_snapshot");
    assert.deepEqual(h.openIds("work"), ["w1", "w3"]);
    assert.deepEqual(h.saved("trip"), ["t1", "t2"]);
    assert.equal(h.windowOf("trip"), undefined);
  });
}

test("Firefox keeps a window when the only tab closes while it moves to a new context (#261)", async () => {
  const h = await harness({work: ["w1"]});
  closeWhile(h, "the window opens", ["w1"]);
  h.firefox.fault.tabsMove = id => {
    if (!h.firefox.tabs.has(id)) throw new Error(`Invalid tab ID: ${id}`);
  };
  const {create} = h.firefox.browser.tabs;
  h.firefox.browser.tabs.create = async options => {
    if (!h.firefox.windows.has(options.windowId)) throw new Error(`Invalid window ID: ${options.windowId}`);
    return create(options);
  };
  const reply = await h.background.request("tab.move", {
    windowId: h.windowOf("work"),
    newContextName: "New",
    tabIds: ["w1"],
  });
  assert.equal(reply.code, "moveTabClosed");
  assert.equal(h.firefox.windows.size, 1);
  assert.deepEqual(h.saved("work"), ["w1"]);
});

test("a note or a new parent that was set is not called failed when the user opens a tab meanwhile (#407)", async () => {
  for (const [operation, made] of [
    [{type: "note", context: "Work", tabId: "w2", note: "read"}, h => h.native("w2").metadata.note === "read"],
    [{type: "reparent", context: "Work", tabId: "w3", parentId: "w2"}, h => h.native("w3").metadata.parentId === "w2"],
    [{type: "note", context: "Work", note: "plan"}, h => h.firefox.storage["contexts.v1"].work.note === "plan"],
  ]) {
    const h = await harness();
    const batch = await h.submit(operation);
    // The change is written to the tab, or saved for the context, and then a tab opens.
    const {local} = h.firefox.browser.storage;
    const {sessions, tabs} = h.firefox.browser;
    const {set} = local;
    const {setTabValue} = sessions;
    let opened = false;
    const open = async () => {
      if (opened || !made(h)) return;
      opened = true;
      await tabs.create({windowId: h.windowOf("work"), url: "https://example.com/new", active: false});
    };
    sessions.setTabValue = async (...args) => {
      await setTabValue(...args);
      await open();
    };
    local.set = async values => {
      await set.call(local, values);
      await open();
    };
    const {result} = await h.approve(batch);
    assert.equal(opened, true);
    assert.equal(result.state, "succeeded", `${operation.type}: ${JSON.stringify(result.error)}`);
    assert.ok(made(h));
  }
});

test("an emptied window closes also when Firefox puts a new tab in it instead (#407)", async () => {
  // Firefox does so with browser.tabs.closeWindowWithLastTab set to false. The new tab loads for a moment.
  for (const typed of [false, true]) {
    const h = await harness();
    const windowId = h.windowOf("work");
    const batch = await h.submit(move("Work", "Trip", "w1", "w2", "w3"));
    const {tabs} = h.firefox.browser;
    const {remove} = tabs;
    tabs.remove = async ids => {
      const {url} = h.firefox.tabs.get([ids].flat()[0]);
      if (url === "about:blank" && h.firefox.windowTabs(windowId).length === 1) {
        const made = await tabs.create({windowId, url: "about:blank", active: true});
        Object.assign(h.firefox.tabs.get(made.id), {status: "loading"});
        setTimeout(() => {
          // Or the user has already gone somewhere in it.
          const now = typed ? {url: "https://example.com/typed", title: "Typed"} : {url: "about:newtab"};
          Object.assign(h.firefox.tabs.get(made.id), {status: "complete", ...now});
        }, 20);
      }
      await remove(ids);
      h.firefox.finishClosing();
    };
    const {result} = await h.approve(batch);
    assert.equal(result.state, "succeeded", JSON.stringify(result.error));
    assert.deepEqual(h.saved("trip"), ["t1", "t2", "w1", "w2", "w3"]);
    assert.equal(h.firefox.windows.has(windowId), typed);
    const urls = h.firefox.storage["contexts.v1"].work.tabs.map(({url}) => url);
    assert.deepEqual(urls, typed ? ["https://example.com/typed"] : []);
  }
});

test("a new parent that was not set is reported as failed, also the top level (#407)", async () => {
  for (const [first, parentId] of [
    [[], "w1"],
    [[{type: "reparent", context: "Work", tabId: "w3", parentId: "w2"}], null],
  ]) {
    const h = await harness();
    if (first.length) await h.approve(await h.submit(...first));
    const batch = await h.submit({type: "reparent", context: "Work", tabId: "w3", parentId});
    h.background.run("reparentTab = async () => {}");
    const {result} = await h.approve(batch);
    assert.deepEqual([result.state, result.completed], ["failed", 0], String(parentId));
    assert.match(result.error.message, /differs from the approved plan/);
  }
});

test("a tab opened just before a move closes the emptied window stays, with the context's saved tabs (#407)", async () => {
  const h = await harness();
  await h.closeByHand("w3");
  const windowId = h.windowOf("work");
  const batch = await h.submit(move("Work", "Trip", "w1", "w2"));
  const {local} = h.firefox.browser.storage;
  const {set} = local;
  let opened = false;
  local.set = async values => {
    await set.call(local, values);
    // The last thing before the window closes: its context is saved without tabs.
    if (opened || values["contexts.v1"]?.work.tabs.length !== 0) return;
    opened = true;
    await h.firefox.browser.tabs.create({windowId, url: "https://example.com/new", active: false});
  };
  const {result} = await h.approve(batch);
  assert.equal(opened, true);
  assert.equal(result.state, "succeeded", JSON.stringify(result.error));
  assert.deepEqual(
    h.firefox.windowTabs(windowId).map(item => item.url),
    ["https://example.com/new"],
  );
  assert.deepEqual(h.saved("trip"), ["t1", "t2", "w1", "w2"]);
  const saved = h.firefox.storage["contexts.v1"].work.tabs.map(({url}) => url);
  assert.deepEqual(
    saved.sort(),
    ["https://example.com/new", "https://example.com/w3"],
    "the closed tab stays saved too",
  );
});

// The same numbers for the same seed, between 0 and 1 (mulberry32).
function seeded(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

// A random batch in which pages go to other addresses while tabs move, open and close, and with `user`, someone opens
// tabs and goes to other pages too. Returns what is wrong afterwards.
async function randomBatch(seed, user) {
  const random = seeded(seed);
  const pick = list => list[Math.floor(random() * list.length)];
  const h = await harness({live: pick([["work"], ["work", "home"]]), trip: ["t1", "t2", "t3"]});
  const names = {work: "Work", trip: "Trip", home: "Home"};
  const where = {work: ["w1", "w2", "w3"], trip: ["t1", "t2", "t3"], home: ["h1"]};
  const card = id => `https://example.com/${id}`;
  const operations = [];
  for (let count = 1 + Math.floor(random() * 4); count; count--) {
    const from = pick(Object.keys(where).filter(id => where[id].length));
    // Often the tab that was moved last, whose address the batch has just changed.
    const id = random() < 0.5 ? where[from].at(-1) : pick(where[from]);
    const type = pick(["move", "move", "close", "note", "reparent"]);
    const parentId = where[from].find(other => other !== id);
    if (type === "note") operations.push({type, context: names[from], tabId: id, note: `n${count}`});
    else if (type === "reparent") {
      // One at most, as a second one could ask for a loop.
      const first = !operations.some(({type: other}) => other === type);
      if (parentId && first) operations.push({type, context: names[from], tabId: id, parentId});
    } else {
      where[from] = where[from].filter(other => other !== id);
      const to = pick(Object.keys(where).filter(other => other !== from));
      if (type === "move") where[to].push(id);
      operations.push(type === "move" ? move(names[from], names[to], id) : close(names[from], id));
    }
  }
  if (!operations.length) return {problems: [], completed: 0, state: "succeeded"};
  const batch = await h.submit(...operations);

  const problems = [];
  const {tabs, storage, sessions} = h.firefox.browser;
  const {set} = storage.local;
  const {setTabValue} = sessions;
  const {create, move: moveTab, remove} = tabs;
  const closes = new Set(operations.filter(({type}) => type === "close").flatMap(({tabIds}) => tabIds));
  let added = 0;
  const happen = async () => {
    for (const item of h.firefox.tabs.values()) {
      if (!item.discarded && item.metadata && random() < 0.15)
        item.url = `${item.url.split("?")[0]}?${Math.floor(random() * 9)}`;
    }
    const win = pick([...h.firefox.windows.values()]);
    if (user && win && random() < 0.1)
      await create({windowId: win.id, url: `https://example.com/new${++added}`, active: false});
  };
  // Between any two things that the batch does.
  storage.local.set = async values => {
    await set.call(storage.local, values);
    if (values["contexts.v1"]) await happen();
  };
  sessions.setTabValue = async (...args) => {
    await setTabValue(...args);
    await happen();
  };
  tabs.create = async options => {
    const result = await create(options);
    await happen();
    return structuredClone(h.firefox.tabs.get(result.id) ?? result);
  };
  tabs.move = async (...args) => {
    const result = await moveTab(...args);
    await happen();
    return result;
  };
  tabs.remove = async ids => {
    for (const nativeId of [ids].flat()) {
      const {metadata, url} = h.firefox.tabs.get(nativeId) ?? {};
      if (closes.has(metadata?.id) && url !== card(metadata.id)) problems.push(`closed ${metadata.id} at ${url}`);
    }
    return remove(ids);
  };
  const {result} = await h.approve(batch);
  Object.assign(tabs, {create, move: moveTab, remove});
  Object.assign(sessions, {setTabValue});
  Object.assign(storage.local, {set});
  await settle();

  const places = Object.keys(names).flatMap(id =>
    (h.windowOf(id) ? h.openIds(id) : h.saved(id)).map(tabId => [tabId, id]),
  );
  const place = id => places.filter(([tabId]) => tabId === id).map(([, at]) => at);
  const all = ["w1", "w2", "w3", "t1", "t2", "t3", "h1"];
  const done = operations.slice(0, result.completed);
  for (const id of all) {
    const closed = done.some(({type, tabIds}) => type === "close" && tabIds.includes(id));
    if (place(id).length !== (closed ? 0 : 1)) problems.push(`${id} is ${place(id).length} times there`);
  }
  // A tab that the user opened is still open, or saved with the context whose window closed again.
  const urls = [
    ...[...h.firefox.tabs.values()].map(item => item.url),
    ...Object.values(h.firefox.storage["contexts.v1"]).flatMap(({tabs: saved}) => saved.map(({url}) => url)),
  ];
  for (let index = 1; index <= added; index++) {
    if (!urls.some(url => url.split("?")[0] === `https://example.com/new${index}`))
      problems.push(`new${index} is gone`);
  }
  if (result.state === "failed") {
    const {type, tabIds: [id] = [], source, context, tabId, note} = operations[result.completed];
    const from = Object.keys(names).find(key => names[key] === (source ?? context));
    if (type === "note") {
      const saved = h.firefox.storage["contexts.v1"][from].tabs.find(item => item.id === tabId);
      if ((h.native(tabId)?.metadata ?? saved)?.note === note)
        problems.push(`failed, but the note on ${tabId} was set`);
    } else if (type !== "reparent" && place(id)[0] !== from) problems.push(`failed, but ${type} ${id} was made`);
  } else if (result.state !== "succeeded") problems.push(result.state);
  return {problems, completed: result.completed, state: result.state};
}

for (const user of [false, true]) {
  test(`random batches ${user ? "with a user who acts meanwhile " : ""}lose, double and wrongly close nothing, and report what was done (#369)`, async () => {
    const wrong = [];
    const states = {succeeded: 0, failed: 0};
    // With a user, 10036 reported a note that was set as failed, and 10074 closed a tab that had just opened (#407).
    for (let seed = 10030; seed < 10090; seed++) {
      const {problems, state} = await randomBatch(seed, user);
      states[state]++;
      if (problems.length) wrong.push([seed, ...problems]);
    }
    assert.deepEqual(wrong, []);
    assert.ok(states.succeeded > 10 && states.failed > 3, JSON.stringify(states));
  });
}
