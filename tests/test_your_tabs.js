"use strict";

// "Your tabs": the counts of open tabs, the sites with the most tabs, and the breakdown of known sites.
// The page reads the open tabs from the background ("tab.overview") and counts them in tab-stats.js.

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const {createFirefox, loadBackground, loadScript} = require("./helpers/firefox");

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
  assert.deepEqual(scripts(read("tabs.html")), ["i18n.js", "tab-stats.js", "tab-counts.js", "tabs-page.js"]);
  assert.match(read("tabs.html"), /<a href="options\.html">/);
});
