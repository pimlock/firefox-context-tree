"use strict";

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const {createFirefox, loadBackground, tab} = require("./helpers/firefox");

const WORK = "firefox-container-1";
const PERSONAL = "firefox-container-2";

async function setup(tabs, {live = ["home"], firefox: options = {}, extra = {}} = {}) {
  const contexts = {home: {id: "home", name: "Home", tabs}, ...extra};
  const firefox = createFirefox({contexts, live, enforceContainers: true, ...options});
  for (const name of ["Work", "Personal"]) {
    await firefox.browser.contextualIdentities.create({name, color: "blue", icon: "circle"});
  }
  const background = loadBackground(firefox);
  const windowId = [...firefox.windows.keys()][0];
  const request = async (method, params = {}) => {
    const reply = await background.request(method, {windowId, ...params});
    assert.equal(reply.ok, true, `${method}: ${reply.error}`);
    return reply.result;
  };
  const strip = (id = windowId) =>
    firefox
      .windowTabs(id)
      .map(item => [item.metadata?.id ?? "?", item.cookieStoreId.replace("firefox-", "")].join(" "));
  const tree = async () => new Map((await request("tree.get", {appearance: true})).map(node => [node.id, node]));
  return {firefox, background, windowId, request, strip, tree};
}

test("a new tab opens in the chosen container, or in none", async () => {
  const {firefox, request, windowId} = await setup([tab("a", null, {cookieStoreId: WORK}), tab("b")]);
  const opened = async params => {
    const {tabId} = await request("tab.open", {url: "about:newtab", ...params});
    return firefox.tabs.get(tabId);
  };
  const inside = await opened({afterId: "a", containerId: PERSONAL});
  assert.equal(inside.cookieStoreId, PERSONAL);
  assert.equal(inside.index, 1, "below the tab it was opened from");
  assert.equal((await opened({parentId: "a", containerId: "firefox-default"})).cookieStoreId, "firefox-default");
  assert.equal(firefox.windowTabs(windowId).length, 4);
});

test("a container that no longer exists opens no tab", async () => {
  const {background, firefox, windowId} = await setup([tab("a")]);
  for (const [method, params] of [
    ["tab.open", {url: "about:newtab"}],
    ["tab.reopen-in-container", {tabIds: ["a"]}],
  ]) {
    const reply = await background.request(method, {windowId, containerId: "firefox-container-9", ...params});
    assert.equal(reply.code, "containerMissing", method);
  }
  assert.equal(firefox.windowTabs(windowId).length, 1);
});

test("a tab reopened in a container stays the same tab of the tree", async () => {
  const {firefox, request, strip, tree, windowId} = await setup([
    tab("a"),
    tab("b", "a", {note: "Read", label: "Mine", folded: true, openedAt: 5, lastUsedAt: 7}),
    tab("b1", "b"),
    tab("c", null, {active: true}),
  ]);
  const before = (await tree()).get("b");
  assert.deepEqual(await request("tab.reopen-in-container", {tabIds: ["b", "c"], containerId: WORK}), {
    reopened: 2,
    loading: 0,
  });

  assert.deepEqual(strip(), ["a default", "b container-1", "b1 default", "c container-1"]);
  const after = await tree();
  const {tabId: _, cookieStoreId: __, pageTitle: _p, ...kept} = after.get("b");
  const {tabId: ___, cookieStoreId: ____, pageTitle: _q, ...expected} = before;
  assert.deepEqual(kept, expected);
  assert.equal(after.get("b1").parentId, "b");
  assert.equal(after.get("c").active, true, "the active tab stays active");
  assert.deepEqual(
    firefox.recentlyClosed.map(entry => entry.tab.title).sort(),
    ["b", "c"],
    "Firefox can bring the old tabs back",
  );
  assert.equal(firefox.windowTabs(windowId).length, 4);
});

test("a tab reopened in a container keeps its group, pin, mute, and unloaded state", async () => {
  const {firefox, request, strip, tree} = await setup([
    tab("p", null, {pinned: true}),
    tab("g"),
    tab("h"),
    tab("u", null, {discarded: true}),
  ]);
  const group = await request("group.create", {tabIds: ["g"], title: "Trip"});
  await request("tab.mute", {tabIds: ["g"], muted: true});
  await request("tab.reopen-in-container", {tabIds: ["p", "g", "u"], containerId: PERSONAL});

  assert.deepEqual(strip(), ["p container-2", "g container-2", "h default", "u container-2"]);
  const after = await tree();
  assert.equal(after.get("p").pinned, true);
  assert.equal(after.get("g").groupId, group.id, "a group whose only tab reopens does not close");
  assert.equal((await request("group.list"))[0].title, "Trip");
  assert.equal(firefox.tabs.get(after.get("g").tabId).muted, true);
  assert.equal(after.get("u").discarded, true, "an unloaded tab does not load");
});

test("reopening skips tabs already in the container and pages Firefox does not open in one", async () => {
  const {background, firefox, request, windowId} = await setup([
    tab("a", null, {cookieStoreId: WORK}),
    tab("b", null, {url: "about:config"}),
    tab("c"),
  ]);
  const ids = firefox.windowTabs(windowId).map(item => item.id);
  assert.deepEqual(await request("tab.reopen-in-container", {tabIds: ["a", "b", "c"], containerId: WORK}), {
    reopened: 1,
    loading: 0,
  });
  assert.deepEqual(
    firefox
      .windowTabs(windowId)
      .slice(0, 2)
      .map(item => item.id),
    ids.slice(0, 2),
  );
  const reply = await background.request("tab.reopen-in-container", {windowId, tabIds: ["b"], containerId: WORK});
  assert.equal(reply.code, "containerPages");
});

test("a tab whose page asks to stay keeps its place, and no copy is left", async () => {
  const {firefox, request, strip, windowId} = await setup([tab("a", null, {active: true}), tab("a1", "a"), tab("b")]);
  const [kept] = firefox.windowTabs(windowId);
  const {remove} = firefox.browser.tabs;
  firefox.browser.tabs.remove = async id => (id === kept.id ? undefined : remove(id));
  assert.deepEqual(await request("tab.reopen-in-container", {tabIds: ["a"], containerId: WORK}), {
    reopened: 0,
    loading: 0,
  });
  assert.deepEqual(strip(), ["a default", "a1 default", "b default"]);
  assert.equal(firefox.tabs.get(kept.id).active, true);
});

test("a saved context opens when a tab's container was deleted, and its window is told once", async () => {
  const tabs = [
    tab("a", null, {cookieStoreId: "firefox-container-9", active: true, note: "n"}),
    tab("b", "a", {cookieStoreId: WORK}),
  ];
  const {firefox, request, strip} = await setup([tab("x")], {extra: {trip: {id: "trip", name: "Trip", tabs}}});
  const {windowId: opened} = await request("context.open", {contextId: "trip"});
  assert.deepEqual(strip(opened), ["a default", "b container-1"]);
  assert.equal(firefox.windowTabs(opened)[0].metadata.note, "n");
  assert.deepEqual(await request("container.lost", {windowId: opened}), {tabs: 1});
  assert.deepEqual(await request("container.lost", {windowId: opened}), {tabs: 0});
});

test("a context whose tabs fail to open for another reason still fails", async () => {
  const {firefox, background, windowId} = await setup([tab("x")], {
    extra: {trip: {id: "trip", name: "Trip", tabs: [tab("a", null, {cookieStoreId: WORK})]}},
  });
  firefox.browser.tabs.create = async () => {
    throw new Error("Firefox said no");
  };
  const reply = await background.request("context.open", {windowId, contextId: "trip"});
  assert.equal(reply.ok, false);
  assert.match(reply.error, /Firefox said no/);
});

test("a tab that still waits for its site stays, with its address", async () => {
  const {firefox, background, request, strip, windowId} = await setup([tab("a"), tab("b"), tab("c"), tab("n")]);
  const [, b, c, n] = firefox.windowTabs(windowId).map(item => firefox.tabs.get(item.id));
  Object.assign(b, {url: "about:blank", status: "loading", title: "slow.example/report"});
  // Just after Firefox makes the tab, only its title tells.
  Object.assign(c, {url: "about:newtab", status: "complete", title: "slow.example/other"});
  Object.assign(n, {url: "about:newtab", status: "complete", title: "New Tab"});
  assert.deepEqual(await request("tab.reopen-in-container", {tabIds: ["a", "b", "c", "n"], containerId: WORK}), {
    reopened: 2,
    loading: 2,
  });
  assert.deepEqual(strip(), ["a container-1", "b default", "c default", "n container-1"]);
  assert.equal(firefox.tabs.has(b.id) && firefox.tabs.has(c.id), true);
  const reply = await background.request("tab.reopen-in-container", {windowId, tabIds: ["b"], containerId: WORK});
  assert.equal(reply.code, "containerLoading");
});

test("a collapsed group stays collapsed when one of its tabs reopens", async () => {
  const {request, strip} = await setup([tab("x", null, {active: true}), tab("a"), tab("b"), tab("c")]);
  const {id} = await request("group.create", {tabIds: ["a", "b", "c"], title: "G"});
  await request("group.update", {groupId: id, collapsed: true});
  await request("tab.reopen-in-container", {tabIds: ["b"], containerId: WORK});
  assert.deepEqual(strip(), ["x default", "a default", "b container-1", "c default"]);
  assert.deepEqual(
    (await request("group.list")).map(group => [group.id, group.collapsed]),
    [[id, true]],
  );
});

test("a client's batch works on a parked context whose container was deleted, and the log says so", async () => {
  const gone = {cookieStoreId: "firefox-container-9"};
  const trip = {id: "trip", name: "Trip", tabs: [tab("t1", null, {...gone, active: true}), tab("t2", null, gone)]};
  const {firefox, background} = await setup([tab("a"), tab("b", null, {active: true})], {extra: {trip}});
  const {steps} = await background.call("actionSteps", [
    {type: "move", contextId: "home", destinationId: "trip", tabIds: ["a"]},
    {type: "note", contextId: "trip", tabId: "t2", note: "hi"},
  ]);
  const record = {steps: JSON.parse(JSON.stringify(steps)), completed: 0};
  background.sandbox.batch = record;
  await background.run("runActionSteps(batch, batch.steps, async () => {})");
  assert.equal(record.state, "succeeded", record.error);
  assert.equal(record.lostContainers, 2);
  const saved = firefox.storage["contexts.v1"].trip.tabs;
  assert.deepEqual(
    saved.map(({id, note}) => [id, note]),
    [
      ["t1", ""],
      ["t2", "hi"],
      ["a", ""],
    ],
  );
});

// Firefox's own Reopen Closed Tab, or Context Tree's, for the latest closed tab.
const reopeners = {
  Firefox: ({firefox}) => firefox.browser.sessions.restore(firefox.recentlyClosed[0].tab.sessionId),
  "Context Tree": ({request}) => request("tab.closed.restore", {latest: true}),
};

test("the old tab comes back beside the tab in the container, which keeps its place and children", async () => {
  for (const [name, reopen] of Object.entries(reopeners)) {
    const h = await setup([
      tab("p"),
      tab("b", "p", {note: "Read", label: "Mine", folded: true}),
      tab("b1", "b"),
      tab("c", null, {active: true}),
    ]);
    await h.request("tab.reopen-in-container", {tabIds: ["b"], containerId: WORK});
    await reopen(h);
    const tree = [...(await h.tree()).values()];
    assert.deepEqual(
      tree.map(node => [node.id.length > 2 ? "old" : node.id, node.parentId, node.cookieStoreId === WORK]),
      [
        ["p", null, false],
        ["old", "p", false],
        ["b", "p", true],
        ["b1", "b", false],
        ["c", null, false],
      ],
      name,
    );
    const [, old, moved] = tree;
    assert.deepEqual([old.note, old.label, old.folded], ["Read", "Mine", false]);
    assert.deepEqual([moved.note, moved.label, moved.folded], ["Read", "Mine", true]);
  }
});

test("the old tab gets its children back when its replacement in the container is closed (#292)", async () => {
  for (const [name, reopen] of Object.entries(reopeners)) {
    const tabs = [
      tab("p"),
      tab("b", "p", {note: "Read", label: "Mine"}),
      tab("b1", "b"),
      tab("c", null, {active: true}),
    ];
    const h = await setup(tabs);
    const nodes = async () => [...(await h.tree()).values()].map(node => `${node.id}<${node.parentId ?? ""}`);
    await h.request("tab.reopen-in-container", {tabIds: ["b"], containerId: WORK});
    const old = h.firefox.recentlyClosed[0];
    await h.firefox.browser.tabs.remove(h.firefox.windowTabs(h.windowId)[1].id);
    assert.deepEqual(await nodes(), ["p<", "b1<p", "c<"]);
    // Firefox does not keep a tab whose page never answered.
    const inWork = h.firefox.recentlyClosed.splice(0, h.firefox.recentlyClosed.length, old)[0];
    await reopen(h);
    for (let i = 0; i < 4; i++) await h.tree();
    assert.deepEqual(await nodes(), ["p<", "b<p", "b1<b", "c<"], name);
    const {note, label, cookieStoreId} = (await h.tree()).get("b");
    assert.deepEqual([note, label, cookieStoreId], ["Read", "Mine", "firefox-default"]);
    // The tab in the container can come back too, and then has an ID of its own.
    h.firefox.recentlyClosed.unshift(inWork);
    await reopen(h);
    for (let i = 0; i < 4; i++) await h.tree();
    const shown = await nodes();
    assert.equal(new Set(shown.map(text => text.split("<")[0])).size, 5);
    assert.deepEqual(
      shown.filter(text => /^(p|b|b1|c)</.test(text)),
      ["p<", "b<p", "b1<b", "c<"],
    );
  }
});

test("the old tab that gets its ID back keeps the newer note, name and folding (#292)", async () => {
  for (const isRestarted of [false, true]) {
    const tabs = [tab("b", null, {note: "Old", label: "Old name"}), tab("b1", "b"), tab("c", null, {active: true})];
    const h = await setup(tabs);
    await h.request("tab.reopen-in-container", {tabIds: ["b"], containerId: WORK});
    const old = h.firefox.recentlyClosed[0];
    await h.request("tab.note.set", {tabId: "b", note: "New"});
    await h.request("tab.name.set", {tabId: "b", name: "New name"});
    await h.request("tab.fold", {tabId: "b", folded: true});
    await h.request("context.save");
    if (!isRestarted) await h.request("tab.note.set", {tabId: "b", note: "Newest"});
    await h.firefox.browser.tabs.remove(h.firefox.windowTabs(h.windowId)[0].id);
    await h.tree();
    // After a restart of the background, only the saved context has them.
    if (isRestarted) {
      for (const event of Object.values(h.firefox.events).flatMap(group => Object.values(group))) event.listeners = [];
    }
    const background = isRestarted ? loadBackground(h.firefox) : h.background;
    const nodes = async () => (await background.request("tree.get", {windowId: h.windowId})).result;
    await nodes();
    await h.firefox.browser.sessions.restore(old.tab.sessionId);
    for (let i = 0; i < 4; i++) await nodes();
    const [back, child] = await nodes();
    assert.deepEqual(
      [back.id, back.note, back.label, back.folded, child.parentId],
      ["b", isRestarted ? "New" : "Newest", "New name", true, "b"],
    );
  }
});

test("the old tab of a group comes back into the group, also after the group was closed and came back", async () => {
  const h = await setup([tab("a"), tab("g"), tab("h")]);
  const group = await h.request("group.create", {tabIds: ["g", "h"], title: "Trip"});
  await h.request("tab.reopen-in-container", {tabIds: ["g"], containerId: WORK});
  await h.request("tree.get");
  await h.request("group.close", {groupId: group.id});
  await h.request("branch.undo");
  const old = h.firefox.recentlyClosed.find(entry => entry.tab?.title === "g");
  await h.firefox.browser.sessions.restore(old.tab.sessionId);
  for (let i = 0; i < 3; i++) await h.request("tree.get");
  const groups = await h.request("group.list");
  assert.deepEqual(
    groups.map(item => item.title),
    ["Trip"],
  );
  assert.equal([...(await h.tree()).values()].filter(node => node.groupId === groups[0].id).length, 3);
});

test("a reopen that fails half way leaves the tab as it was", async () => {
  const h = await setup([tab("a", null, {active: true, note: "n"}), tab("a1", "a")]);
  const before = [...(await h.tree()).values()];
  const {remove} = h.firefox.browser.tabs;
  const [kept] = h.firefox.windowTabs(h.windowId);
  h.firefox.browser.tabs.remove = async id => {
    if (id === kept.id) throw new Error("Firefox said no");
    return remove(id);
  };
  const reply = await h.background.request("tab.reopen-in-container", {
    windowId: h.windowId,
    tabIds: ["a"],
    containerId: WORK,
  });
  assert.equal(reply.ok, false);
  assert.deepEqual([...(await h.tree()).values()], before);
});

test("after Stay on page, the discarded copy comes back without the tab's children or group", async () => {
  const h = await setup([tab("a", null, {active: true, note: "n"}), tab("a1", "a"), tab("b")]);
  const group = await h.request("group.create", {tabIds: ["a", "b"], title: "G"});
  const {remove} = h.firefox.browser.tabs;
  const kept = [...h.firefox.tabs.values()].find(item => item.metadata.id === "a");
  h.firefox.browser.tabs.remove = async id => (id === kept.id ? undefined : remove(id));
  await h.request("tab.reopen-in-container", {tabIds: ["a"], containerId: WORK});
  h.firefox.browser.tabs.remove = remove;
  for (let i = 0; i < 2; i++) await h.request("tree.get");

  // The user takes the tab out of the group, and it stays out.
  await h.request("group.remove", {tabIds: ["a"], includeDescendants: true});
  h.firefox.events.sessions.onChanged.fire();
  for (let i = 0; i < 2; i++) await h.request("tree.get");
  assert.equal((await h.tree()).get("a").groupId, undefined);
  assert.equal((await h.request("group.list"))[0].id, group.id);

  // The tab moves down, so the copy comes back in front of it.
  await h.request("tab.place", {tabId: "a", targetId: "b", position: "after"});
  await reopeners.Firefox(h);
  for (let i = 0; i < 3; i++) await h.request("tree.get");
  const tree = await h.tree();
  assert.equal(tree.get("a").tabId, kept.id, "the tab that stayed keeps its ID");
  assert.equal(tree.get("a").note, "n");
  assert.equal(tree.get("a1").parentId, "a");
  assert.equal(tree.size, 4);
});

test("only containers that share an icon get a letter, and no two get the same one (#278)", async () => {
  const names = ["Bank", "work", "Webshop", "Żabka", "Work", "Travel"];
  const icons = ["dollar", "circle", "circle", "circle", "circle", "tree"];
  let list = names.map((name, index) => ({
    cookieStoreId: `c${index}`,
    name,
    colorCode: "#37adff",
    iconUrl: `resource://c/${icons[index]}.svg`,
  }));
  const node = () => ({style: {setProperty() {}}, dataset: {}, setAttribute() {}});
  const sandbox = vm.createContext({
    browser: {contextualIdentities: {query: async () => list}},
    document: {createElement: node},
    t: (_key, name) => name,
  });
  vm.runInContext(readFileSync(join(__dirname, "../extension/container-marks.js"), "utf8"), sandbox);
  vm.runInContext(readFileSync(join(__dirname, "../extension/split-view.js"), "utf8"), sandbox);
  const letters = async () => {
    await vm.runInContext("Containers.load()", sandbox);
    return list.map(
      ({cookieStoreId}) =>
        vm.runInContext(`Containers.mark({cookieStoreId: "${cookieStoreId}"})`, sandbox).dataset.letter,
    );
  };
  const key = () => JSON.stringify(vm.runInContext('Containers.key({cookieStoreId: "c1"})', sandbox));
  assert.deepEqual(await letters(), [undefined, "W", "W2", "Ż", "W3", undefined]);
  const before = key();
  list = list.filter(({name}) => name === "work" || name === "Travel");
  assert.deepEqual(await letters(), [undefined, undefined]);
  assert.notEqual(key(), before, "a row with the mark is drawn again");
});
