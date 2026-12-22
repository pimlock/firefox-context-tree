"use strict";

// Tab names (#73) and audio state (#82) through the background's internal API: a name replaces the page
// title everywhere a tab is shown, keeps the page title next to it, and travels with the tab.

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {createFirefox, loadBackground, loadScript, tab} = require("./helpers/firefox");

function setup(options) {
  const firefox = createFirefox(options);
  return {firefox, ...loadBackground(firefox)};
}

const node = (id, extra = {}) => ({
  id,
  parentId: null,
  folded: false,
  label: null,
  openedAt: 1,
  lastUsedAt: null,
  note: "",
  ...extra,
});
const page = (id, extra = {}) => ({url: `https://example.com/${id}`, title: `${id} page`, ...extra});

async function rows(h, windowId) {
  const reply = await h.request("tree.get", {windowId, appearance: true});
  assert.equal(reply.ok, true, reply.error);
  return reply.result.map(({id, title, pageTitle, label}) => ({id, title, pageTitle, label}));
}

test("naming a tab shows the name instead of the page title, and clearing it shows the page title again", async () => {
  const h = setup();
  const {windowId} = h.firefox.openWindow([
    {...page("mail"), pinned: true, active: true, metadata: node("mail")},
    {...page("docs"), metadata: node("docs")},
  ]);
  const name = (tabId, value) => h.request("tab.name.set", {windowId, tabId, name: value});

  assert.deepEqual((await name("mail", "  Work mail  ")).result, {name: "Work mail"});
  assert.deepEqual(await rows(h, windowId), [
    {id: "mail", title: "Work mail", pageTitle: "mail page", label: "Work mail"},
    {id: "docs", title: "docs page", pageTitle: "docs page", label: null},
  ]);
  const [native] = h.firefox.windowTabs(windowId);
  assert.equal(h.firefox.tabs.get(native.id).metadata.label, "Work mail", "stored with the tab's session value");

  assert.deepEqual((await name("mail", "")).result, {name: ""});
  assert.deepEqual((await rows(h, windowId))[0], {id: "mail", title: "mail page", pageTitle: "mail page", label: null});

  await name("docs", "Spec");
  assert.deepEqual((await name("docs", "   ")).result, {name: ""}, "a blank name clears it");
  await name("docs", "Spec");
  assert.deepEqual((await name("docs", "docs page")).result, {name: ""}, "the page title itself is no name");
  assert.equal((await rows(h, windowId))[1].label, null);
});

test("tab names are checked", async () => {
  const h = setup();
  const {windowId} = h.firefox.openWindow([{...page("a"), metadata: node("a")}]);
  const name = (tabId, value) => h.request("tab.name.set", {windowId, tabId, name: value});
  assert.equal((await name("a", "x".repeat(201))).code, "tabNameLength");
  assert.equal((await name("a", 7)).code, "tabNameLength");
  assert.equal((await name("missing", "Name")).code, "tabMissing");
  assert.equal((await h.request("tab.name.set", {tabId: "a", name: "Name"})).code, "contextOrWindow");
  assert.equal((await name("a", "x".repeat(200))).ok, true);
});

test("a tab's name survives parking and reopening, and the reopened tab still knows its page title", async () => {
  const h = setup({contexts: {work: {id: "work", name: "Work", tabs: []}}});
  const {windowId} = h.firefox.openWindow(
    [
      {...page("mail"), active: true, metadata: node("mail")},
      {...page("docs"), metadata: node("docs")},
    ],
    {contextId: "work"},
  );
  await h.request("tab.name.set", {windowId, tabId: "docs", name: "Spec"});
  assert.equal((await h.request("context.park", {windowId})).ok, true);

  const saved = h.firefox.storage["contexts.v1"].work.tabs.find(item => item.id === "docs");
  assert.deepEqual([saved.title, saved.pageTitle, saved.label], ["Spec", "docs page", "Spec"]);

  const reopened = (await h.request("context.open", {contextId: "work"})).result.windowId;
  await h.idle();
  const docs = h.firefox.windowTabs(reopened).find(item => item.url.endsWith("/docs"));
  assert.equal(docs.title, "docs page", "an unloaded tab is titled with its page title, not the name");
  assert.deepEqual((await rows(h, reopened))[1], {id: "docs", title: "Spec", pageTitle: "docs page", label: "Spec"});
});

test("a tab in a parked context can be named and unnamed", async () => {
  const h = setup({
    contexts: {
      trip: {
        id: "trip",
        name: "Trip",
        tabs: [tab("flight", null, {title: "Flight 123", active: true}), tab("hotel", null, {title: "Hotel"})],
      },
    },
  });
  const name = value => h.request("tab.name.set", {contextId: "trip", tabId: "flight", name: value});
  const saved = () => h.firefox.storage["contexts.v1"].trip.tabs[0];

  assert.equal((await name("Outbound")).ok, true);
  assert.deepEqual([saved().title, saved().pageTitle, saved().label], ["Outbound", "Flight 123", "Outbound"]);
  const listed = (await h.request("palette.tabs", {windowId: h.firefox.openWindow().windowId, all: true})).result;
  assert.deepEqual(
    listed.filter(item => item.contextId === "trip").map(({title, pageTitle, label}) => ({title, pageTitle, label})),
    [
      {title: "Outbound", pageTitle: "Flight 123", label: "Outbound"},
      {title: "Hotel", pageTitle: "Hotel", label: null},
    ],
  );

  await name("");
  assert.deepEqual([saved().title, saved().pageTitle, saved().label], ["Flight 123", "Flight 123", null]);
});

test("saved tabs imported with a separate label show the label and keep the title as the page title", async () => {
  const h = setup({
    contexts: {
      old: {id: "old", name: "Old", tabs: [tab("a", null, {title: "Real title", label: "Imported label"})]},
    },
  });
  const {windowId} = h.firefox.openWindow([{...page("here"), active: true, metadata: node("here")}]);
  const [listed] = (await h.request("palette.tabs", {windowId, all: true})).result.filter(
    item => item.contextId === "old",
  );
  assert.deepEqual([listed.title, listed.pageTitle, listed.label], ["Imported label", "Real title", "Imported label"]);
});

test("a saved tab whose title is its name has no known page title, so keeping or saving the name never drops it", async () => {
  const imported = {title: "Custom from Sidebery", label: "Custom from Sidebery"};
  const h = setup({
    contexts: {
      old: {
        id: "old",
        name: "Old",
        tabs: [tab("a", null, {...imported, active: true}), tab("b", null, imported)],
      },
    },
  });
  const {windowId} = h.firefox.openWindow([{...page("here"), active: true, metadata: node("here")}]);
  const listed = (await h.request("palette.tabs", {windowId, all: true})).result.filter(
    item => item.contextId === "old",
  );
  assert.deepEqual(
    listed.map(({title, pageTitle}) => [title, pageTitle]),
    [
      ["Custom from Sidebery", null],
      ["Custom from Sidebery", null],
    ],
  );
  const name = (tabId, value) => h.request("tab.name.set", {contextId: "old", tabId, name: value});
  const saved = id => h.firefox.storage["contexts.v1"].old.tabs.find(item => item.id === id);

  assert.deepEqual((await name("a", "Custom from Sidebery")).result, {name: "Custom from Sidebery"});
  assert.equal(saved("a").label, "Custom from Sidebery", "the name is not mistaken for the page title");
  assert.equal(saved("a").pageTitle, undefined);

  await name("b", "");
  assert.deepEqual(
    [saved("b").label, saved("b").title],
    [null, "https://example.com/b"],
    "a removed name leaves the URL until the page title is known",
  );

  await h.request("context.open", {contextId: "old"});
  await h.idle();
  const opened = [...h.firefox.tabs.values()].find(item => item.url === "https://example.com/b");
  assert.equal(opened.title, "https://example.com/b", "an unloaded tab is never titled with a name");
});

test("an unloaded tab whose name is its only title reopens titled with its URL, and the name stays", async () => {
  const named = {title: "Custom from Sidebery", label: "Custom from Sidebery"};
  const h = setup({
    contexts: {
      old: {id: "old", name: "Old", tabs: [tab("a", null, {active: true}), tab("b", null, named)]},
    },
  });
  const {windowId} = (await h.request("context.open", {contextId: "old"})).result;
  await h.idle();
  const b = h.firefox.windowTabs(windowId).find(item => item.url === "https://example.com/b");
  assert.equal(b.discarded, true);
  assert.equal(b.title, "https://example.com/b", "the name is never taken for the page title");
  const row = (await rows(h, windowId)).find(item => item.id === "b");
  assert.deepEqual(row, {
    id: "b",
    title: "Custom from Sidebery",
    pageTitle: null,
    label: "Custom from Sidebery",
  });
  assert.deepEqual((await h.request("tab.name.set", {windowId, tabId: "b", name: "Custom from Sidebery"})).result, {
    name: "Custom from Sidebery",
  });
});

test("an unloaded tab titled with its URL has no known page title, and parking never saves the URL as one", async () => {
  const h = setup({contexts: {work: {id: "work", name: "Work", tabs: []}}});
  const url = id => `https://example.com/${id}`;
  const {windowId} = h.firefox.openWindow(
    [
      {...page("here"), active: true, metadata: node("here")},
      {url: url("named"), title: url("named"), discarded: true, metadata: node("named", {label: "Spec"})},
      {url: url("plain"), title: url("plain"), discarded: true, metadata: node("plain")},
      {url: "https://example.com/", title: "https://example.com", discarded: true, metadata: node("root")},
      {...page("titled"), discarded: true, metadata: node("titled")},
      {url: url("loaded"), title: url("loaded"), metadata: node("loaded")},
    ],
    {contextId: "work"},
  );
  const expected = [
    ["here", "here page", "here page"],
    ["named", "Spec", null],
    ["plain", url("plain"), null],
    ["root", "https://example.com/", null],
    ["titled", "titled page", "titled page"],
    ["loaded", url("loaded"), url("loaded")],
  ];
  assert.deepEqual(
    (await rows(h, windowId)).map(({id, title, pageTitle}) => [id, title, pageTitle]),
    expected,
  );
  const listed = async () =>
    (await h.request("palette.tabs", {windowId: h.firefox.openWindow().windowId, all: true})).result
      .filter(item => item.contextId === "work")
      .map(({tabId, title, pageTitle}) => [tabId, title, pageTitle]);
  assert.deepEqual(await listed(), expected, "the palette agrees with the sidebar");

  assert.equal((await h.request("context.park", {windowId})).ok, true);
  const saved = h.firefox.storage["contexts.v1"].work.tabs;
  assert.deepEqual(
    saved.map(({id, title, pageTitle}) => [id, title, pageTitle]),
    expected,
  );
  assert.deepEqual((await listed()).slice(0, 5), expected.slice(0, 5));

  const reopened = (await h.request("context.open", {contextId: "work"})).result.windowId;
  await h.idle();
  assert.deepEqual(
    (await rows(h, reopened)).slice(1, 5).map(({id, title, pageTitle}) => [id, title, pageTitle]),
    expected.slice(1, 5),
  );
});

test("a URL that an earlier version saved as a page title is not shown as one", async () => {
  const url = "https://example.com/a";
  const h = setup({
    contexts: {
      old: {id: "old", name: "Old", tabs: [tab("a", null, {title: "Spec", label: "Spec", pageTitle: url})]},
    },
  });
  const {windowId} = h.firefox.openWindow([{...page("here"), active: true, metadata: node("here")}]);
  const listed = (await h.request("palette.tabs", {windowId, all: true})).result.find(item => item.contextId === "old");
  assert.deepEqual([listed.title, listed.pageTitle], ["Spec", null]);
});

test("a named tab that reopens as a placeholder never takes its name for its page title", async () => {
  const url = "data:text/plain,shopping%20list";
  const h = setup({
    contexts: {
      work: {id: "work", name: "Work", tabs: []},
      old: {
        id: "old",
        name: "Old",
        tabs: [tab("f", null, {url: "file:///tmp/a.txt", title: "Notes", label: "Notes", active: true})],
      },
    },
  });
  let {windowId} = h.firefox.openWindow(
    [
      {...page("here"), active: true, metadata: node("here")},
      {url, title: url, metadata: node("list")},
    ],
    {contextId: "work"},
  );
  const saved = () => {
    const {title, label, pageTitle} = h.firefox.storage["contexts.v1"].work.tabs.find(item => item.id === "list");
    return [title, label, pageTitle];
  };
  const list = async () => (await rows(h, windowId)).find(item => item.id === "list");
  const name = value => h.request("tab.name.set", {windowId, tabId: "list", name: value});
  const park = async () => assert.equal((await h.request("context.park", {windowId})).ok, true);
  const reopen = async contextId => {
    windowId = (await h.request("context.open", {contextId})).result.windowId;
    await h.idle();
  };

  await name("Groceries");
  await park();
  assert.deepEqual(saved(), ["Groceries", "Groceries", url]);
  await reopen("work");
  assert.match(h.firefox.windowTabs(windowId)[1].url, /^moz-extension:\/\/test\/placeholder\.html#/);
  assert.deepEqual(await list(), {id: "list", title: "Groceries", pageTitle: url, label: "Groceries"});
  await name("Shopping");
  assert.deepEqual(await list(), {id: "list", title: "Shopping", pageTitle: url, label: "Shopping"});
  await name("");
  assert.deepEqual(await list(), {id: "list", title: url, pageTitle: url, label: null});
  await park();
  assert.deepEqual(saved(), [url, null, url]);

  await reopen("old");
  const [imported] = await rows(h, windowId);
  assert.deepEqual(
    [imported.title, imported.pageTitle],
    ["Notes", "file:///tmp/a.txt"],
    "nor when only a name was saved",
  );
});

test("saving an unloaded tab's URL unchanged does not turn it into a name", async () => {
  const url = "https://example.com/a";
  const h = setup({contexts: {old: {id: "old", name: "Old", tabs: [tab("a", null, {title: url})]}}});
  const {windowId} = h.firefox.openWindow([
    {...page("here"), active: true, metadata: node("here")},
    {url, title: url, discarded: true, metadata: node("a")},
  ]);
  for (const place of [{windowId}, {contextId: "old"}]) {
    const reply = await h.request("tab.name.set", {...place, tabId: "a", name: url});
    assert.deepEqual(reply.result, {name: ""});
  }
  await h.request("tab.name.set", {contextId: "old", tabId: "a", name: "Spec"});
  const [saved] = h.firefox.storage["contexts.v1"].old.tabs;
  assert.deepEqual([saved.label, saved.title, saved.pageTitle], ["Spec", "Spec", undefined]);
});

test("tree.get and palette tabs report which open tabs play sound", async () => {
  const h = setup({contexts: {trip: {id: "trip", name: "Trip", tabs: [tab("saved")]}}});
  const {windowId} = h.firefox.openWindow([
    {...page("radio"), audible: true, active: true, metadata: node("radio")},
    {...page("quiet"), metadata: node("quiet")},
    {...page("hushed"), audible: true, mutedInfo: {muted: true}, metadata: node("hushed")},
  ]);
  const tree = (await h.request("tree.get", {windowId, appearance: true})).result;
  assert.deepEqual(
    tree.map(({audible, muted}) => [audible, muted]),
    [
      [true, false],
      [false, false],
      [true, true],
    ],
  );
  const listed = (await h.request("palette.tabs", {windowId, all: true})).result;
  assert.deepEqual(
    listed.map(({audible, muted}) => [audible, muted]),
    [
      [true, false],
      [false, false],
      [true, true],
      [false, false],
    ],
  );
});

test("a rename or note in an open window tells the extension's pages which tab changed, and a rename is counted", async () => {
  const h = setup();
  const {windowId, tabIds} = h.firefox.openWindow([
    {...page("mail"), active: true, metadata: node("mail")},
    {...page("docs"), metadata: node("docs")},
  ]);
  const announced = [];
  h.firefox.browser.runtime.sendMessage = async message => {
    announced.push(structuredClone(message));
    throw new Error("Could not establish connection. Receiving end does not exist.");
  };

  assert.equal((await h.request("tab.name.set", {windowId, tabId: "docs", name: "Spec"})).ok, true);
  assert.deepEqual(announced, [{tabNodeChanged: tabIds[1]}]);
  assert.equal((await h.request("tab.note.set", {windowId, tabId: "mail", note: "Reply"})).ok, true);
  assert.deepEqual(announced.at(-1), {tabNodeChanged: tabIds[0]});

  const counts = Object.values(h.firefox.storage["actionAnalytics.v1"]);
  assert.deepEqual(counts, [{"tab.name.set": 1, "tab.note.set": 1}]);
});

test("a page title over 200 characters saved as it is leaves the tab unnamed, and a longer new name is refused", async () => {
  const title = "Quarterly planning notes ".repeat(12).trim();
  const h = setup({
    contexts: {
      old: {id: "old", name: "Old", tabs: [tab("a", null, {title}), tab("b", null, {title, label: title})]},
    },
  });
  const {windowId} = h.firefox.openWindow([
    {...page("a", {title}), active: true, metadata: node("a")},
    {...page("b"), metadata: node("b", {label: title})},
  ]);
  for (const place of [{windowId}, {contextId: "old"}]) {
    const name = (tabId, value) => h.request("tab.name.set", {...place, tabId, name: value});
    assert.deepEqual((await name("a", title)).result, {name: ""});
    assert.deepEqual((await name("b", title)).result, {name: title}, "an imported long name is kept");
    assert.equal((await name("a", `${title}!`)).code, "tabNameLength");
    assert.equal((await name("a", "x".repeat(201))).code, "tabNameLength");
  }
  assert.equal((await rows(h, windowId))[0].label, null);
});

const groupUrl = name => `moz-extension://test/group.html#${encodeURIComponent(name)}`;

test("renaming an open group page changes its address in place and keeps its position, children and note", async () => {
  const h = setup({contexts: {work: {id: "work", name: "Work", tabs: []}}});
  const {windowId, tabIds} = h.firefox.openWindow(
    [
      {...page("here"), active: true, metadata: node("here")},
      {
        url: groupUrl("Reading list"),
        title: "Reading list",
        metadata: node("g", {parentId: "here", folded: true, note: "Soon", label: "Reading list"}),
      },
      {...page("child"), metadata: node("child", {parentId: "g"})},
    ],
    {contextId: "work"},
  );
  const updates = [];
  const update = h.firefox.browser.tabs.update;
  h.firefox.browser.tabs.update = (id, options) => {
    updates.push([id, structuredClone(options)]);
    return update(id, options);
  };
  const name = value => h.request("tab.name.set", {windowId, tabId: "g", name: value});
  const special = "R&D 100% #1 / “świat” 🌲?";

  assert.deepEqual((await name(` ${special} `)).result, {name: special});
  assert.deepEqual(updates, [[tabIds[1], {url: groupUrl(special), loadReplace: true}]], "no new history entry");
  const tree = (await h.request("tree.get", {windowId, appearance: true})).result;
  assert.deepEqual(
    tree.map(({id, parentId, title, folded, note}) => [id, parentId, title, folded, note]),
    [
      ["here", null, "here page", false, ""],
      ["g", "here", special, true, "Soon"],
      ["child", "g", "child page", false, ""],
    ],
  );
  assert.deepEqual([tree[1].pageTitle, tree[1].url, tree[1].group], [special, groupUrl(special), true]);

  assert.equal((await name("  ")).code, "groupPageNameRequired");
  assert.equal((await name("x".repeat(201))).code, "tabNameLength");
  assert.equal((await name("cut emoji \ud83c")).ok, true, "half a character does not break the address");
  await name(special);
  assert.equal(h.firefox.tabs.get(tabIds[1]).url, groupUrl(special));

  assert.equal((await h.request("context.park", {windowId})).ok, true);
  const saved = h.firefox.storage["contexts.v1"].work.tabs[1];
  assert.deepEqual([saved.url, saved.title, saved.note], [groupUrl(special), special, "Soon"]);
  const reopened = (await h.request("context.open", {contextId: "work"})).result.windowId;
  await h.idle();
  assert.equal(h.firefox.windowTabs(reopened)[1].url, groupUrl(special));
  assert.equal((await rows(h, reopened))[1].title, special);
});

test("renaming a saved group page stores its new address, so it reopens with the new name", async () => {
  const h = setup({
    contexts: {
      old: {
        id: "old",
        name: "Old",
        tabs: [
          tab("g", null, {url: groupUrl("Reading list"), title: "Reading list", label: "Reading list", note: "Soon"}),
          tab("child", "g", {active: true}),
        ],
      },
    },
  });
  const name = value => h.request("tab.name.set", {contextId: "old", tabId: "g", name: value});
  assert.deepEqual((await name("Weekend reading")).result, {name: "Weekend reading"});
  const [saved, child] = h.firefox.storage["contexts.v1"].old.tabs;
  assert.deepEqual([saved.url, saved.title, saved.note], [groupUrl("Weekend reading"), "Weekend reading", "Soon"]);
  assert.equal(child.parentId, "g");
  assert.equal((await name("")).code, "groupPageNameRequired");

  const here = h.firefox.openWindow([{...page("here"), active: true, metadata: node("here")}]).windowId;
  const listed = (await h.request("palette.tabs", {windowId: here, all: true})).result;
  assert.deepEqual(
    listed.map(({title, pageTitle, url, group}) => [title, pageTitle, url, group]),
    [
      ["here page", "here page", "https://example.com/here", false],
      ["Weekend reading", "Weekend reading", groupUrl("Weekend reading"), true],
      ["child", "child", "https://example.com/child", false],
    ],
  );
});

test("a group page renamed before its address followed the name catches up when that name is saved", async () => {
  const stale = {url: groupUrl("Reading list"), title: "Reading list", label: "Weekend"};
  const h = setup({contexts: {old: {id: "old", name: "Old", tabs: [tab("g", null, {...stale, title: "Weekend"})]}}});
  const {windowId, tabIds} = h.firefox.openWindow([
    {url: stale.url, title: stale.title, active: true, metadata: node("g", {label: "Weekend"})},
  ]);
  assert.deepEqual(await rows(h, windowId), [{id: "g", title: "Weekend", pageTitle: "Reading list", label: "Weekend"}]);
  for (const place of [{windowId}, {contextId: "old"}]) {
    assert.deepEqual((await h.request("tab.name.set", {...place, tabId: "g", name: "Weekend"})).result, {
      name: "Weekend",
    });
  }
  assert.equal(h.firefox.tabs.get(tabIds[0]).url, groupUrl("Weekend"));
  assert.equal(h.firefox.storage["contexts.v1"].old.tabs[0].url, groupUrl("Weekend"));
});

test("a renamed group page whose address does not change keeps the new name on its row", async () => {
  const firefox = createFirefox();
  const h = loadBackground(firefox, {globals: {setTimeout: callback => setImmediate(callback)}});
  const {windowId} = firefox.openWindow([
    {url: groupUrl("Reading list"), title: "Reading list", active: true, metadata: node("g")},
  ]);
  firefox.browser.tabs.update = async () => {};
  assert.equal((await h.request("tab.name.set", {windowId, tabId: "g", name: "Weekend"})).ok, true);
  assert.equal((await rows({...h, firefox}, windowId))[0].title, "Weekend");
});

test("the group page follows its address: heading and tab title change without a reload", () => {
  const heading = {textContent: "Group"};
  const listeners = [];
  const globals = {
    location: {hash: "#Reading%20list"},
    document: {title: "Group", getElementById: () => heading},
    addEventListener: (type, listener) => type === "hashchange" && listeners.push(listener),
  };
  globals.window = globals;
  loadScript("group.js", globals);
  assert.deepEqual([heading.textContent, globals.document.title], ["Reading list", "Reading list"]);
  globals.location.hash = "#100%25%20done";
  for (const listener of listeners) listener();
  assert.deepEqual([heading.textContent, globals.document.title], ["100% done", "100% done"]);
});
