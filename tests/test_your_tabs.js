"use strict";

// "Your tabs": the counts of open tabs, the sites with the most tabs, and the breakdown of known sites.
// The page reads the open tabs from the background ("tab.overview") and counts them in tab-stats.js.

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const vm = require("node:vm");
const {createFirefox, loadBackground, loadScript, source, tab} = require("./helpers/firefox");
const {pageContext} = require("./helpers/i18n");

const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 17, 12);
const read = file => readFileSync(join(__dirname, "..", "extension", file), "utf8");
const plain = value => JSON.parse(JSON.stringify(value));

function stats(tabs, now = NOW) {
  const {sandbox, run} = loadScript("tab-stats.js");
  sandbox.tabs = tabs;
  return {
    stats: plain(run(`tabStats(tabs, ${now})`)),
    breakdown: site => plain(run(`siteBreakdown(${JSON.stringify(site)}, tabs)`)),
    site: url => run(`tabSite(${JSON.stringify(url)})`),
  };
}

const open = (url, extra = {}) => ({windowId: 1, url, title: url, discarded: false, openedAt: null, ...extra});

test("Your tabs counts open, loaded, duplicated and recently opened tabs", () => {
  const {stats: result} = stats([
    open("https://github.com/acme/app/pull/7", {title: "Fix login", openedAt: NOW - DAY}),
    open("https://github.com/acme/app/pull/7", {title: "Fix login", windowId: 2, discarded: true}),
    open("https://github.com/acme/app/pull/7", {windowId: 2, openedAt: NOW - 7 * DAY}),
    open("https://docs.google.com/document/d/1/edit", {openedAt: NOW - 7 * DAY + 1}),
    open("https://www.example.com/a#top", {discarded: true, openedAt: NOW - 30 * DAY}),
    open("https://www.example.com/a#end", {openedAt: 0}),
    open("about:newtab"),
    open("about:newtab"),
    open("about:blank", {windowId: 3}),
    open("about:blank", {windowId: 3}),
  ]);
  assert.equal(result.open, 10);
  assert.equal(result.windows, 3);
  assert.equal(result.loaded, 8);
  assert.equal(result.newThisWeek, 2, "a tab opened exactly 7 days ago, or at an unknown time, is not new");
  assert.equal(result.duplicates, 2, "the copies beyond the first; blank pages and other fragments are not copies");
  assert.deepEqual(result.duplicatePages, [
    {url: "https://github.com/acme/app/pull/7", title: "Fix login", site: "github.com", tabs: 3, windows: 2},
  ]);
});

test("Your tabs ranks sites by open tabs, without www. and without pages that are not on the web", () => {
  const {stats: result, site} = stats([
    open("https://www.example.com/a"),
    open("http://example.com/b"),
    open("https://github.com/acme/app"),
    open("https://gist.github.com/acme/1"),
    open("https://alpha.test/"),
    open("about:preferences"),
    open("moz-extension://abc/tabs.html"),
    open("file:///tmp/notes.txt"),
    open("not a url"),
  ]);
  assert.deepEqual(result.sites, [
    {site: "example.com", count: 2, known: false},
    {site: "alpha.test", count: 1, known: false},
    {site: "gist.github.com", count: 1, known: false},
    {site: "github.com", count: 1, known: true},
  ]);
  assert.equal(result.open - result.sites.reduce((sum, row) => sum + row.count, 0), 4);
  assert.equal(site("https://www.github.com/acme"), "github.com");
  assert.equal(site("http://localhost:3000/a"), "localhost:3000", "a port is another site");
  assert.equal(site("about:blank"), null);
  assert.equal(site(undefined), null);
});

test("GitHub tabs break down by repository and by kind, read from the address alone", () => {
  const {breakdown} = stats([
    open("https://github.com/acme/app/pull/7"),
    open("https://github.com/Acme/App/pull/7/files"),
    open("https://github.com/acme/app/pulls?q=is%3Aopen"),
    open("https://github.com/acme/app/issues/12"),
    open("https://github.com/acme/app"),
    open("https://github.com/acme/app/blob/main/README.md"),
    open("https://github.com/acme/site/tree/main/docs"),
    open("https://github.com/acme/site/actions/runs/1"),
    open("https://github.com/pulls"),
    open("https://github.com/issues/assigned"),
    open("https://github.com/notifications"),
    open("https://github.com/acme"),
    open("https://github.com/settings/profile"),
    open("https://example.com/acme/app/pull/1"),
  ]);
  assert.deepEqual(breakdown("github.com"), {
    site: "github.com",
    count: 13,
    groups: [
      {
        id: "repository",
        named: true,
        rows: [
          {name: "acme/app", count: 6},
          {name: null, count: 5},
          {name: "acme/site", count: 2},
        ],
      },
      {
        id: "kind",
        named: false,
        rows: [
          {name: "other", count: 4},
          {name: "pullRequests", count: 4},
          {name: "code", count: 3},
          {name: "issues", count: 2},
        ],
      },
    ],
  });
  assert.equal(breakdown("example.com"), null, "a site without a breakdown has none");
  assert.equal(breakdown("constructor"), null);
});

test("a page open more than once is failed only when every copy is, and is named by a copy that knows its title (#367)", () => {
  const url = "https://example.com/report";
  const copies = (...tabs) => stats(tabs.map(extra => open(url, extra))).stats.duplicatePages;
  const page = {url, title: "Weekly report", site: "example.com", tabs: 2, windows: 1};
  const failed = {title: "Weekly report", failed: true};
  assert.deepEqual(copies(failed, failed), [{...page, failed: true}]);
  assert.deepEqual(copies({failed: true}, failed), [{...page, failed: true}], "one copy never had a title");
  assert.deepEqual(copies({...failed, title: "Older title"}, {title: "Weekly report"}), [page]);
  assert.deepEqual(copies({failed: true}, {failed: true}), [{...page, title: url, failed: true}]);
});

test("path segments named like built-in properties are ordinary pages, and GitHub's own pages are not owners", () => {
  const {breakdown} = stats([
    open("https://github.com/constructor"),
    open("https://github.com/acme/app/toString"),
    open("https://github.com/acme/app/__proto__"),
    open("https://github.com/solutions/ci-cd"),
    open("https://docs.google.com/constructor/x"),
  ]);
  const [repositories, kinds] = breakdown("github.com").groups;
  assert.deepEqual(repositories.rows, [
    {name: "acme/app", count: 2},
    {name: null, count: 2},
  ]);
  assert.deepEqual(kinds.rows, [{name: "other", count: 4}]);
  assert.deepEqual(breakdown("docs.google.com").groups[0].rows, [{name: "other", count: 1}]);
});

test("Google Docs tabs break down by kind of document", () => {
  const {breakdown} = stats([
    open("https://docs.google.com/document/d/1/edit"),
    open("https://docs.google.com/document/d/2/edit"),
    open("https://docs.google.com/spreadsheets/d/3/edit#gid=0"),
    open("https://docs.google.com/presentation/d/4/edit"),
    open("https://docs.google.com/forms/d/5/edit"),
    open("https://docs.google.com/"),
  ]);
  assert.deepEqual(breakdown("docs.google.com").groups, [
    {
      id: "kind",
      named: false,
      rows: [
        {name: "documents", count: 2},
        {name: "forms", count: 1},
        {name: "other", count: 1},
        {name: "presentations", count: 1},
        {name: "spreadsheets", count: 1},
      ],
    },
  ]);
});

test("the background lists every open tab of normal windows with its stored opening time, and nothing else", async () => {
  const firefox = createFirefox();
  const h = loadBackground(firefox);
  const node = (id, openedAt) => ({
    id,
    parentId: null,
    folded: false,
    label: null,
    openedAt,
    lastUsedAt: null,
    note: "",
  });
  const first = firefox.openWindow([
    {url: "https://github.com/acme/app/pull/7", title: "Fix login", active: true, metadata: node("a", 1000)},
    {url: "https://example.com/", title: "Example", discarded: true, metadata: node("b", null)},
  ]);
  const second = firefox.openWindow([{url: "https://example.com/", title: "Example"}]);
  firefox.openWindow([{url: "https://secret.example/", title: "Secret", incognito: true}], {incognito: true});
  const reply = await h.request("tab.overview");
  assert.equal(reply.ok, true, reply.error);
  assert.deepEqual(reply.result, [
    {
      windowId: first.windowId,
      url: "https://github.com/acme/app/pull/7",
      title: "Fix login",
      discarded: false,
      openedAt: 1000,
    },
    {windowId: first.windowId, url: "https://example.com/", title: "Example", discarded: true, openedAt: null},
    {windowId: second.windowId, url: "https://example.com/", title: "Example", discarded: false, openedAt: null},
  ]);
  assert.equal(firefox.storage["actionAnalytics.v1"], undefined, "reading the tabs is not a counted action");
});

test("the background gives a failed page's earlier title, also after a restart, and marks it (#367)", async () => {
  const url = "https://example.com/report";
  const saved = {...tab("report", null, {url, title: "Weekly report", pageTitle: "Weekly report"})};
  const firefox = createFirefox({contexts: {work: {id: "work", name: "Work", tabs: [saved]}}, live: ["work"]});
  const [item] = firefox.tabs.values();
  Object.assign(item, {title: "Problem loading page", favIconUrl: "chrome://global/skin/icons/info.svg"});
  firefox.openWindow([{url: "https://example.com/new", title: "Problem loading page", favIconUrl: item.favIconUrl}]);
  const {result} = await loadBackground(firefox).request("tab.overview");
  assert.deepEqual(
    result.map(({title, failed}) => ({title, failed})),
    [
      {title: "Weekly report", failed: true},
      {title: "https://example.com/new", failed: true},
    ],
  );
});

test("Your tabs is its own page, linked from Settings' menu and Home, which only load the counts", () => {
  const options = read("options.html");
  const nav = options.slice(options.indexOf('class="settings-nav activity-nav"'));
  assert.match(
    nav.slice(0, nav.indexOf("</nav>")),
    /<a href="tabs\.html" target="_blank" rel="noopener" data-i18n-title="optionsOpensInNewTab"><span data-i18n="yourTabsTitle"><\/span> <span class="external-icon" aria-hidden="true"><\/span><\/a>/,
  );
  const home = options.slice(options.indexOf('<section id="home"'), options.indexOf('<section id="appearance"'));
  assert.match(home, /<ul id="home-tab-counts" class="tab-counts"/);
  assert.match(home, /<a class="row" href="tabs\.html" target="_blank" rel="noopener"/);
  const scripts = html => [...html.matchAll(/<script src="([^"]+)"/g)].map(match => match[1]);
  assert.ok(!scripts(options).includes("tabs-page.js"), "Settings does not load the page");
  for (const file of ["tab-stats.js", "tab-counts.js"]) assert.ok(scripts(options).includes(file), file);
  assert.deepEqual(scripts(read("tabs.html")), [
    "i18n.js",
    "tab-failed.js",
    "tab-stats.js",
    "tab-counts.js",
    "tabs-page.js",
  ]);
  assert.match(read("tabs.html"), /<a href="options\.html">/);
});

// A document where, as in Firefox, taking a node out of the page or moving it drops the focus.
class Node {
  constructor(document, tag) {
    Object.assign(this, {document, tag, children: [], parentNode: null, hidden: false, own: "", style: {}, href: ""});
    this.attributes = {};
  }
  get textContent() {
    return this.own + this.children.map(child => child.textContent).join("");
  }
  set textContent(text) {
    for (const child of [...this.children]) child.remove();
    this.own = text;
  }
  get firstElementChild() {
    return this.children[0] ?? null;
  }
  get nextSibling() {
    return this.parentNode?.children[this.parentNode.children.indexOf(this) + 1] ?? null;
  }
  get isConnected() {
    return this === this.document.body || Boolean(this.parentNode?.isConnected);
  }
  get hash() {
    return this.href;
  }
  setAttribute(name, value) {
    this.attributes[name] = value;
  }
  remove() {
    if (this.contains(this.document.activeElement)) this.document.activeElement = this.document.body;
    this.parentNode?.children.splice(this.parentNode.children.indexOf(this), 1);
    this.parentNode = null;
  }
  insertBefore(node, next) {
    node.remove();
    this.children.splice(next ? this.children.indexOf(next) : this.children.length, 0, node);
    node.parentNode = this;
  }
  append(...nodes) {
    for (const node of nodes) this.insertBefore(node, null);
  }
  replaceChildren(...nodes) {
    this.textContent = "";
    this.append(...nodes);
  }
  contains(node) {
    return node === this || this.children.some(child => child.contains(node));
  }
  closest() {
    return this.hidden ? this : (this.parentNode?.closest() ?? null);
  }
  querySelectorAll(tag) {
    return this.children.flatMap(child => [...(child.tag === tag ? [child] : []), ...child.querySelectorAll(tag)]);
  }
  querySelector(tag) {
    return this.querySelectorAll(tag)[0] ?? null;
  }
  focus() {
    this.document.activeElement = this;
  }
}

// Loads the page's scripts on the elements of tabs.html that they use. `refresh(tabs)` is what follows a change of the
// open tabs, `go(hash)` is following a link, and `go(hash, {event: false})` is before the page has heard of it.
async function yourTabsPage(tabs, hash = "") {
  const document = {createElement: tag => new Node(document, tag), getElementById: id => elements[id] ?? null};
  document.body = document.activeElement = new Node(document, "body");
  const elements = {};
  const add = (parent, ...ids) => {
    for (const id of ids) {
      elements[id] = new Node(document, id);
      parent.append(elements[id]);
    }
  };
  add(document.body, "tabs-title", "tabs-status", "tabs-overview", "tabs-site");
  add(elements["tabs-overview"], "tab-counts", "tabs-sites-heading", "tabs-sites", "tabs-sites-empty");
  add(elements["tabs-overview"], "tabs-sites-more", "tabs-duplicates", "tabs-duplicates-empty");
  add(elements["tabs-site"], "tabs-site-back", "tabs-site-heading", "tabs-site-groups");
  const location = {hash, pathname: "/tabs.html"};
  const listeners = {};
  const timers = [];
  let started = 0;
  const event = name => ({addListener: listener => (listeners[name] = listener)});
  let reply = {ok: true, result: tabs};
  const sandbox = pageContext({
    document,
    location,
    URL,
    history: {replaceState: () => (location.hash = "")},
    setTimeout: callback => {
      started++;
      return timers.push(callback);
    },
    clearTimeout: () => timers.splice(0),
    browser: {
      runtime: {sendMessage: async () => reply, onMessage: event("message")},
      tabs: Object.fromEntries(
        ["onCreated", "onRemoved", "onAttached", "onDetached", "onUpdated"].map(name => [name, event(name)]),
      ),
    },
  });
  sandbox.window = {addEventListener: (name, listener) => (listeners[name] = listener), scrollTo() {}};
  for (const file of ["tab-failed.js", "tab-stats.js", "tab-counts.js", "tabs-page.js"])
    vm.runInContext(source(file), sandbox);
  await new Promise(setImmediate);
  return {
    elements,
    links: () => elements["tabs-sites"].querySelectorAll("a"),
    link: site => elements["tabs-sites"].querySelectorAll("a").find(link => link.href === `#${site}`),
    // A name, not the node: when a comparison fails, assert would print the whole document, which takes a minute.
    focused: () => document.activeElement.tag + document.activeElement.href,
    go(to, {event: heard = true} = {}) {
      location.hash = to;
      if (heard) listeners.hashchange();
    },
    heard: () => listeners.hashchange(),
    changed: change => listeners.onUpdated(1, change),
    waiting: () => timers.length,
    // How many times a refresh was put off to wait for the next change.
    started: () => started,
    async refresh(next) {
      reply = next ? {ok: true, result: next} : {ok: false, error: "no answer"};
      listeners.onRemoved();
      timers.shift()();
      await new Promise(setImmediate);
    },
  };
}

const github = open("https://github.com/acme/app");
const docs = open("https://docs.google.com/document/d/1/edit");
const other = open("https://example.com/");

test("a refresh of Your tabs keeps the focused site's row, also when its place changes", async () => {
  const page = await yourTabsPage([github, github, docs, other]);
  const row = page.link("docs.google.com");
  row.focus();
  await page.refresh([github, docs, docs, docs, other, other]);
  assert.ok(page.links()[0] === row, "the row moved to the top");
  assert.equal(page.focused(), "a#docs.google.com");
  assert.match(row.textContent, /3$/);
  await page.refresh([other, other, github, github, docs]);
  assert.deepEqual(
    page.links().map(link => link.href),
    ["#github.com", "#docs.google.com"],
  );
  assert.equal(page.focused(), "a#docs.google.com");
});

test("a site's row that goes away passes the focus to the list's heading, not to another site", async () => {
  const page = await yourTabsPage([github, docs, other]);
  page.link("github.com").focus();
  await page.refresh([docs, other]);
  assert.equal(page.focused(), "tabs-sites-heading");
  page.link("docs.google.com").focus();
  await page.refresh([other]);
  assert.equal(page.focused(), "tabs-sites-heading");
  await page.refresh([github, other]);
  assert.equal(page.focused(), "tabs-sites-heading", "a new row does not take the focus");
});

test("a refresh of a site's breakdown keeps the focus, and the overview takes it when the site has no tabs", async () => {
  const page = await yourTabsPage([github, docs], "#github.com");
  const {"tabs-site-back": back, "tabs-site": site} = page.elements;
  back.focus();
  await page.refresh([github, github, docs]);
  assert.equal(page.focused(), "tabs-site-back");
  await page.refresh([docs]);
  assert.equal(page.focused(), "tabs-sites-heading");
  await page.refresh([github, docs]);
  assert.equal(site.hidden, true, "the site does not open by itself under the user's focus");
  assert.equal(page.focused(), "tabs-sites-heading");
  page.go("#github.com");
  assert.equal(page.focused(), "tabs-site-heading");
});

test("a refresh between following a link and the page hearing of it does not undo the link", async () => {
  const page = await yourTabsPage([github, docs]);
  page.link("github.com").focus();
  page.go("#github.com", {event: false});
  await page.refresh([github, docs]);
  page.heard();
  assert.equal(page.elements["tabs-site"].hidden, false);
  assert.equal(page.focused(), "tabs-site-heading");
  page.elements["tabs-site-back"].focus();
  page.go("", {event: false});
  await page.refresh([github, docs]);
  page.heard();
  assert.equal(page.focused(), "a#github.com");
});

test("All sites focuses the list's heading when the site is not among those listed", async () => {
  const more = Array.from({length: 11}, (_, index) => open(`https://a${index}.example/`));
  const page = await yourTabsPage([github, ...more], "#github.com");
  page.elements["tabs-site-back"].focus();
  page.go("");
  assert.equal(page.link("github.com")?.href, undefined);
  assert.equal(page.focused(), "tabs-sites-heading");
});

test("when the tabs cannot be read, Your tabs moves the focus from what it hides to its title", async () => {
  const page = await yourTabsPage([github, docs]);
  page.link("github.com").focus();
  await page.refresh(null);
  assert.equal(page.focused(), "tabs-title");
  await page.refresh([github, docs]);
  assert.equal(page.focused(), "tabs-title");
});

test("a page that failed to load has the mark, and the page is read again when only its icon tells (#367)", async () => {
  const copy = open("https://example.com/report", {title: "Weekly report"});
  const failed = {...copy, failed: true};
  const page = await yourTabsPage([failed, failed]);
  const [row] = page.elements["tabs-duplicates"].children;
  const mark = () => row.querySelector("strong").querySelector("span");
  assert.equal(row.querySelector("strong").textContent, "Weekly report");
  assert.equal(mark().className, "failed-mark");
  assert.equal(mark().attributes["aria-label"], "Couldn’t load");
  page.changed({favIconUrl: "chrome://global/skin/icons/info.svg"});
  assert.equal(page.waiting(), 1);
  await page.refresh([copy, copy]);
  assert.equal(mark(), null);
  assert.equal(row.querySelector("strong").textContent, "Weekly report");
});

test("only an error icon that comes or goes reads the open tabs again, not a page that keeps changing its icon", async () => {
  const page = await yourTabsPage([open("https://example.com/")]);
  const error = "chrome://global/skin/icons/info.svg";
  const waits = change => {
    const before = page.started();
    page.changed(change);
    return page.started() > before;
  };
  for (const favIconUrl of [
    "data:image/png;base64,AA",
    "https://example.com/1.png",
    null,
    "data:image/png;base64,BB",
  ]) {
    assert.equal(waits({favIconUrl}), false, favIconUrl);
  }
  assert.equal(waits({favIconUrl: error}), true, "it comes");
  assert.equal(waits({favIconUrl: error}), false, "it is still there");
  assert.equal(waits({favIconUrl: null}), true, "it goes");
  assert.equal(waits({title: "Another"}), true);
});

// The page's timers and its reads of the tabs, on a clock that the test moves.
async function watched(readMs = 0) {
  const clock = {now: 0};
  const timers = [];
  let shows = 0;
  let reads = 0;
  let reading = 0;
  let mostAtOnce = 0;
  const listeners = {};
  const event = name => ({addListener: listener => (listeners[name] = listener)});
  const wait = (run, ms = 0) => {
    const timer = {run, at: clock.now + ms};
    timers.push(timer);
    return timer;
  };
  const sandbox = pageContext({
    document: {getElementById: () => null},
    Date: class extends Date {
      static now() {
        return clock.now;
      }
    },
    setTimeout: wait,
    clearTimeout: timer => timers.includes(timer) && timers.splice(timers.indexOf(timer), 1),
    browser: {
      runtime: {
        sendMessage: () => {
          reads++;
          mostAtOnce = Math.max(mostAtOnce, ++reading);
          return new Promise(resolve =>
            wait(() => {
              reading--;
              resolve({ok: true, result: []});
            }, readMs),
          );
        },
        onMessage: event("message"),
      },
      tabs: Object.fromEntries(
        ["onCreated", "onRemoved", "onAttached", "onDetached", "onUpdated"].map(name => [name, event(name)]),
      ),
    },
  });
  sandbox.show = () => shows++;
  vm.runInContext(source("tab-counts.js"), sandbox);
  vm.runInContext("void watchOpenTabs(show, undefined, {titles: true})", sandbox);
  const advance = async (ms, each = () => {}) => {
    for (const end = clock.now + ms; clock.now < end; ) {
      clock.now += 50;
      if (clock.now % 100 === 0) each();
      for (const timer of timers.filter(({at}) => at <= clock.now)) {
        timers.splice(timers.indexOf(timer), 1);
        timer.run();
      }
      await new Promise(setImmediate);
    }
  };
  const title = () => listeners.onUpdated(1, {title: String(clock.now)});
  await advance(readMs + 50);
  return {advance, title, shows: () => shows, reads: () => reads, mostAtOnce: () => mostAtOnce};
}

test("the page goes on updating while a title changes every 100 ms, and waits for quiet otherwise (#396)", async () => {
  const page = await watched();
  assert.equal(page.shows(), 1);
  await page.advance(10000, page.title);
  assert.ok(page.shows() >= 9 && page.shows() <= 12, `${page.shows()} times in ten seconds`);
  await page.advance(1000);
  const settled = page.shows();
  await page.advance(1000);
  assert.equal(page.shows(), settled, "nothing changes any more");
  page.title();
  await page.advance(200);
  page.title();
  await page.advance(200);
  assert.equal(page.shows(), settled, "a short burst is one update");
  await page.advance(200);
  assert.equal(page.shows(), settled + 1);
});

test("the page also updates when reading the tabs takes longer than that, one read at a time (#396)", async () => {
  const page = await watched(3000);
  assert.equal(page.shows(), 1);
  await page.advance(30000, page.title);
  assert.ok(page.shows() >= 7, `${page.shows()} times in thirty seconds`);
  assert.equal(page.mostAtOnce(), 1);
  await page.advance(10000);
  assert.equal(page.shows(), page.reads(), "the last change is shown");
});
