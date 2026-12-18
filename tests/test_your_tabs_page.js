"use strict";

// The scripts behind "Your tabs": tab-counts.js reads the open tabs, follows their changes and shows the four counts
// (also on Settings' Home); tabs-page.js renders the page and the breakdown its address hash names.

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {FakeEvent, loadScript} = require("./helpers/firefox");

const NOW = Date.now();
const PAGE_IDS = [
  "tab-counts",
  "tabs-status",
  "tabs-overview",
  "tabs-sites",
  "tabs-sites-empty",
  "tabs-sites-more",
  "tabs-duplicates",
  "tabs-duplicates-empty",
  "tabs-site",
  "tabs-site-heading",
  "tabs-site-groups",
];
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
};
const open = (url, extra = {}) => ({windowId: 1, url, title: url, discarded: false, openedAt: null, ...extra});
const texts = node => node.children.map(child => child.textContent);

function fakeDocument(ids) {
  const registry = new Map();
  const document = {activeElement: null};
  class Node {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.attributes = {};
      this.style = {};
      this.className = "";
      this.hidden = false;
      this.text = "";
    }
    get textContent() {
      return this.text + this.children.map(child => child.textContent).join("");
    }
    set textContent(value) {
      this.text = String(value);
      this.children = [];
    }
    set href(value) {
      this.attributes.href = value;
    }
    get hash() {
      return this.attributes.href?.startsWith("#") ? this.attributes.href : "";
    }
    append(...nodes) {
      this.children.push(...nodes);
    }
    replaceChildren(...nodes) {
      this.text = "";
      this.children = nodes;
    }
    setAttribute(key, value) {
      this.attributes[key] = String(value);
    }
    querySelectorAll(tag) {
      return this.children.flatMap(child => [
        ...(child.tagName === tag.toUpperCase() ? [child] : []),
        ...child.querySelectorAll(tag),
      ]);
    }
    focus() {
      document.activeElement = this;
    }
  }
  for (const id of ids) registry.set(id, new Node("div"));
  document.getElementById = id => registry.get(id) ?? null;
  document.createElement = tag => new Node(tag);
  return document;
}

// Loads the scripts of tabs.html, or of Settings (`home`), over a Firefox that answers "tab.overview" with state.tabs.
function load({tabs = [], hash = "", home = false, fail = false, replies} = {}) {
  const state = {tabs, fail, reads: 0, scrolls: 0};
  const timers = [];
  const listeners = new Map();
  const events = Object.fromEntries(
    ["onCreated", "onRemoved", "onAttached", "onDetached", "onUpdated"].map(name => [name, new FakeEvent()]),
  );
  const onMessage = new FakeEvent();
  const document = fakeDocument(home ? ["home-tab-counts"] : PAGE_IDS);
  const location = {hash};
  const browser = {
    tabs: events,
    runtime: {
      onMessage,
      sendMessage: async message => {
        assert.equal(JSON.stringify(message), '{"v":1,"method":"tab.overview"}');
        state.reads++;
        if (replies) return replies.shift();
        return state.fail ? {ok: false, error: "No tabs."} : {ok: true, result: state.tabs};
      },
    },
  };
  const {sandbox, run} = loadScript(["tab-stats.js", "tab-counts.js", ...(home ? [] : ["tabs-page.js"])], {
    browser,
    document,
    location,
    decodeURIComponent,
    Date,
    window: {
      addEventListener: (name, listener) => listeners.set(name, listener),
      scrollTo: () => state.scrolls++,
    },
    setTimeout: (callback, delay) => timers.push({callback, delay}),
    clearTimeout: id => {
      if (timers[id - 1]) timers[id - 1].callback = null;
    },
  });
  const get = id => document.getElementById(id);
  return {
    state,
    sandbox,
    run,
    get,
    events,
    onMessage,
    document,
    timers,
    // Runs the timers that are still due, as when the debounce delay has passed.
    async elapse() {
      for (const timer of timers.splice(0)) timer.callback?.();
      await settle();
    },
    async go(next) {
      location.hash = next;
      listeners.get("hashchange")();
      await settle();
    },
    counts: (id = "tab-counts") => get(id).children.map(item => texts(item)),
    sites: () =>
      get("tabs-sites").children.map(item => {
        const row = item.children[0];
        return [
          row.tagName,
          row.attributes.href ?? null,
          texts(row)[0],
          texts(row)[2],
          row.children[1].children[0].style.width,
        ];
      }),
  };
}

test("Settings' Home shows the four counts with what each one means", async () => {
  const h = load({
    home: true,
    tabs: [
      open("https://example.com/a", {openedAt: NOW - 1000}),
      open("https://example.com/a", {windowId: 2, discarded: true}),
      open("https://example.com/b", {discarded: true}),
    ],
  });
  await settle();
  assert.deepEqual(h.counts("home-tab-counts"), [
    ["3", "Open tabs", "In 2 windows"],
    ["1", "Loaded", "2 unloaded"],
    ["1", "Duplicates", "Extra copies of 1 page"],
    ["1", "New this week", "Opened in the last 7 days"],
  ]);
  h.state.tabs = [open("https://example.com/a")];
  h.events.onRemoved.fire(2);
  await h.elapse();
  assert.deepEqual(h.counts("home-tab-counts")[2], ["0", "Duplicates", "No page is open twice."]);
  assert.deepEqual(h.counts("home-tab-counts")[0], ["1", "Open tabs", "In 1 window"]);
});

test("the counts follow tab changes after a short wait, with one read for a burst of changes", async () => {
  const h = load({home: true, tabs: [open("https://example.com/a")]});
  await settle();
  assert.equal(h.state.reads, 1);
  h.events.onCreated.fire({id: 2});
  h.events.onAttached.fire(2, {});
  h.events.onDetached.fire(2, {});
  h.events.onUpdated.fire(2, {url: "https://example.com/b"}, {});
  h.events.onUpdated.fire(2, {discarded: true}, {});
  assert.equal(h.state.reads, 1, "nothing is read before the wait is over");
  assert.ok(h.timers.every(timer => timer.delay === 250));
  await h.elapse();
  assert.equal(h.state.reads, 2);

  h.events.onUpdated.fire(2, {status: "loading"}, {});
  h.events.onUpdated.fire(2, {title: "New title"}, {});
  await h.elapse();
  assert.equal(h.state.reads, 2, "loading states and, on Home, titles change no count");

  // A new tab's opening time is stored a moment after the tab appears.
  assert.deepEqual(h.onMessage.fire({tabNodeChanged: 2}), [undefined], "the listener answers no message");
  h.onMessage.fire({bridgeState: "off"});
  await h.elapse();
  assert.equal(h.state.reads, 3);
});

test("the page also follows title changes, which its duplicates list shows", async () => {
  const h = load({tabs: [open("https://example.com/a", {title: "Old"}), open("https://example.com/a")]});
  await settle();
  assert.match(h.get("tabs-duplicates").textContent, /^Old/);
  h.state.tabs = [open("https://example.com/a", {title: "New"}), open("https://example.com/a")];
  h.events.onUpdated.fire(1, {title: "New"}, {});
  await h.elapse();
  assert.match(h.get("tabs-duplicates").textContent, /^New/);
});

test("a slow answer never replaces a newer one, and a failed read is not shown as tabs", async () => {
  let answerFirst;
  const first = new Promise(resolve => {
    answerFirst = resolve;
  });
  const h = load({home: true, replies: [first, {ok: true, result: [open("https://example.com/new")]}]});
  h.events.onCreated.fire({id: 2});
  await h.elapse();
  assert.equal(h.counts("home-tab-counts")[0][0], "1");
  answerFirst({ok: true, result: [open("https://a.test/"), open("https://b.test/")]});
  await settle();
  assert.equal(h.counts("home-tab-counts")[0][0], "1", "the first answer arrived last and is dropped");

  const shown = [];
  let failures = 0;
  const failing = load({home: true, replies: [{ok: false, error: "No tabs."}, undefined]});
  failing.sandbox.shown = shown;
  failing.sandbox.failed = () => failures++;
  await failing.run("watchOpenTabs(tabs => shown.push(tabs), failed)");
  await failing.run("watchOpenTabs(tabs => shown.push(tabs), failed)");
  assert.deepEqual([shown.length, failures], [0, 2], "an error reply and no reply both fail");
});

test("an error while showing the tabs is not reported as a failure to read them", async () => {
  const h = load({home: true, tabs: [open("https://example.com/a")]});
  await settle();
  let failures = 0;
  h.sandbox.failed = () => failures++;
  await assert.rejects(h.run('watchOpenTabs(() => { throw new Error("render"); }, failed)'), /render/);
  assert.equal(failures, 0);
});

test("the page lists sites by open tabs, links only the known ones, and lists pages open more than once", async () => {
  const h = load({
    tabs: [
      open("https://github.com/acme/app/pull/7", {title: "Fix login"}),
      open("https://github.com/acme/app/pull/7", {title: "Fix login", windowId: 2}),
      open("https://github.com/acme/app/issues/1"),
      open("https://github.com/acme/app"),
      open("https://example.com/a"),
      open("https://example.com/b"),
      open("about:preferences"),
    ],
  });
  await settle();
  assert.equal(h.counts()[0][0], "7");
  assert.deepEqual(h.sites(), [
    ["A", "#github.com", "github.com", "4", "100%"],
    ["DIV", null, "example.com", "2", "50%"],
  ]);
  const [link] = h.get("tabs-sites").querySelectorAll("a");
  assert.equal(link.attributes["aria-label"], "github.com, 4 open tabs. Show details");
  assert.equal(link.children[3].className, "chevron");
  assert.equal(h.get("tabs-sites").children[1].children[0].children[3].className, "", "no arrow without a breakdown");
  assert.equal(h.get("tabs-sites-more").textContent, "1 more tab on other sites and pages");
  assert.deepEqual([h.get("tabs-sites-more").hidden, h.get("tabs-sites-empty").hidden], [false, true]);
  assert.deepEqual(
    h.get("tabs-duplicates").children.map(row => texts(row.children[0])),
    [["Fix login", "github.com · 2 tabs · 2 windows"]],
  );
  assert.equal(h.get("tabs-duplicates-empty").hidden, true);
  assert.deepEqual([h.get("tabs-overview").hidden, h.get("tabs-site").hidden], [false, true]);
});

test("the page shows the ten sites with the most tabs and counts the rest, and says when there is nothing to list", async () => {
  const many = Array.from({length: 12}, (_, index) => open(`https://site${String(index).padStart(2, "0")}.test/`));
  const h = load({tabs: [...many, open("https://site00.test/again")]});
  await settle();
  assert.equal(h.sites().length, 10);
  assert.deepEqual(h.sites()[0].slice(2), ["site00.test", "2", "100%"]);
  assert.equal(h.sites()[1][4], "50%");
  assert.equal(h.get("tabs-sites-more").textContent, "2 more tabs on other sites and pages");
  assert.equal(h.get("tabs-duplicates-empty").hidden, false, "no page is open twice");
  assert.deepEqual(h.get("tabs-duplicates").children, []);

  const none = load({tabs: [open("about:blank"), open("about:preferences")]});
  await settle();
  assert.deepEqual(none.sites(), []);
  assert.deepEqual([none.get("tabs-sites-empty").hidden, none.get("tabs-sites-more").hidden], [false, true]);
});

test("a known site's address shows its breakdown, moves focus to its heading, and going back returns to its row", async () => {
  const tabs = [
    open("https://github.com/acme/app/pull/7"),
    open("https://github.com/acme/app/issues/1"),
    open("https://github.com/notifications"),
    open("https://docs.google.com/document/d/1/edit"),
  ];
  const h = load({tabs});
  await settle();
  await h.go("#github.com");
  assert.deepEqual([h.get("tabs-overview").hidden, h.get("tabs-site").hidden], [true, false]);
  assert.equal(h.get("tabs-site-heading").textContent, "github.com · 3 open tabs");
  assert.equal(h.document.activeElement, h.get("tabs-site-heading"));
  assert.equal(h.state.scrolls, 1);
  const groups = h
    .get("tabs-site-groups")
    .children.map(section => [
      section.children[0].textContent,
      section.children[1].children[0].children.map(item => texts(item.children[0]).filter(Boolean)),
    ]);
  assert.deepEqual(groups, [
    [
      "By repository",
      [
        ["acme/app", "2"],
        ["Outside a repository", "1"],
      ],
    ],
    [
      "By kind",
      [
        ["Issues", "1"],
        ["Other pages", "1"],
        ["Pull requests", "1"],
      ],
    ],
  ]);
  assert.deepEqual(h.get("tabs-site-groups").querySelectorAll("a"), [], "rows of a breakdown lead nowhere");

  await h.go("");
  assert.deepEqual([h.get("tabs-overview").hidden, h.get("tabs-site").hidden], [false, true]);
  assert.equal(h.document.activeElement.attributes.href, "#github.com", "focus is back on the row that was opened");

  await h.go("#docs.google.com");
  assert.equal(h.get("tabs-site-heading").textContent, "docs.google.com · 1 open tab");
  assert.deepEqual(
    h.get("tabs-site-groups").children.map(section => section.children[0].textContent),
    ["By kind"],
  );

  // The breakdown follows the tabs, and gives way to the overview when the site's last tab closes.
  h.state.tabs = tabs.slice(0, 3);
  h.events.onRemoved.fire(4);
  await h.elapse();
  assert.deepEqual([h.get("tabs-overview").hidden, h.get("tabs-site").hidden], [false, true]);
});

test("an address that names no known site with open tabs, or cannot be decoded, shows the overview", async () => {
  for (const hash of ["#example.com", "#docs.google.com", "#constructor", "#%", "#%E0%A4%A", "#github.com%2F"]) {
    const h = load({hash, tabs: [open("https://github.com/acme/app"), open("https://example.com/")]});
    await settle();
    assert.deepEqual([h.get("tabs-overview").hidden, h.get("tabs-site").hidden], [false, true], hash);
    assert.equal(h.sites().length, 2, hash);
  }
  const encoded = load({hash: "#github%2Ecom", tabs: [open("https://github.com/acme/app")]});
  await settle();
  assert.equal(encoded.get("tabs-site").hidden, false, "an encoded site name is decoded");
});

test("when the tabs cannot be read the page says so, ignores address changes, and recovers with the next read", async () => {
  const h = load({hash: "#github.com", fail: true, tabs: [open("https://github.com/acme/app")]});
  await settle();
  assert.equal(h.get("tabs-status").textContent, "Could not read your tabs.");
  assert.deepEqual([h.get("tabs-overview").hidden, h.get("tabs-site").hidden], [true, true]);
  await h.go("");
  assert.equal(h.get("tabs-status").textContent, "Could not read your tabs.", "no overview of zero tabs");
  assert.deepEqual([h.get("tabs-overview").hidden, h.get("tabs-site").hidden], [true, true]);
  assert.equal(h.state.scrolls, 0);

  h.state.fail = false;
  h.events.onCreated.fire({id: 9});
  await h.elapse();
  assert.equal(h.get("tabs-status").textContent, "");
  assert.equal(h.get("tabs-overview").hidden, false);
  assert.equal(h.counts()[0][0], "1");
});

test("an address change before the first read has answered waits for it", async () => {
  let answer;
  const h = load({
    replies: [
      new Promise(resolve => {
        answer = resolve;
      }),
    ],
  });
  h.get("tabs-status").textContent = "Counting tabs…";
  h.get("tabs-overview").hidden = true;
  await h.go("#github.com");
  assert.equal(h.get("tabs-status").textContent, "Counting tabs…");
  assert.equal(h.get("tabs-overview").hidden, true);
  answer({ok: true, result: [open("https://github.com/acme/app")]});
  await settle();
  assert.equal(h.get("tabs-site-heading").textContent, "github.com · 1 open tab");
});
