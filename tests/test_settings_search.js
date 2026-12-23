"use strict";

// Settings' search on the real options.html, in every language: each setting is found by the title it shows, and
// words inside the titles on Tools and agents find that page only when nothing else matches.

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {loadScript, source} = require("./helpers/firefox");
const {HtmlElement, readHtml} = require("./helpers/html");
const {localeNames} = require("./helpers/i18n");

const TITLES = "h2, h3, strong, summary";
const CONTROLS = "input, select, output, button.shortcut-field";

// Runs settings-pages.js on options.html. `search(text)` types into its field and returns the rows that show.
function settings(locale, {showAll = false} = {}) {
  const html = readHtml(source("options.html"), locale);
  const all = html.querySelectorAll("[id]");
  const get = id => all.find(element => element.id === id) ?? null;
  if (showAll) for (const element of get("tools-blocks").querySelectorAll("[hidden]")) element.hidden = false;
  const activityLinks = html
    .querySelectorAll("a")
    .filter(link => link.closest(".activity-nav"))
    .map(link => Object.assign(link, {cloneNode: () => new HtmlElement("a", {})}));
  loadScript(["search-match.js", "settings-pages.js"], {
    document: {
      getElementById: get,
      querySelectorAll: selector => (selector === ".activity-nav a" ? activityLinks : []),
      createComment: () => new HtmlElement("#comment", {}),
      addEventListener() {},
    },
    MutationObserver: class {
      observe() {}
    },
    location: {hash: ""},
    window: {addEventListener() {}, scrollTo() {}},
  });
  const panes = html.querySelectorAll(".pane").filter(pane => pane.id !== "home");
  const field = get("settings-search");
  let emptyText = "";
  const search = text => {
    field.value = text;
    field.oninput();
    emptyText = get("settings-empty").textContent;
    return panes
      .filter(pane => !pane.hidden)
      .flatMap(pane => pane.querySelectorAll("[data-search]"))
      .filter(row => !row.classList.contains("no-match"));
  };
  const pages = text => [...new Set(search(text).map(row => row.closest(".pane").id))];
  search("a"); // Puts the rows that Home borrows back on their own pages.
  return {panes, search, pages, noMatch: () => emptyText !== ""};
}

test("every setting is found by the title it shows, in every language", () => {
  for (const locale of localeNames()) {
    const {panes, search} = settings(locale, {showAll: true});
    const titles = new Map();
    for (const pane of panes) {
      for (const control of pane.querySelectorAll(CONTROLS)) {
        const row = control.closest("label, .row");
        const title = row?.querySelector(TITLES) ?? row?.querySelector("span");
        assert.ok(title?.textContent.trim(), `${pane.id}: #${control.id} has no title`);
        titles.set(title, control.id);
      }
      for (const title of pane.querySelectorAll(TITLES)) if (title.dataset.i18n) titles.set(title, title.id);
    }
    assert.ok(titles.size > 25, `${titles.size} titles`);
    for (const [title, id] of titles) {
      const row = title.closest("[data-search]");
      const text = title.textContent.trim();
      assert.ok(row, `“${text}” (#${id}) is in no row that the search looks at`);
      assert.ok(search(text).includes(row), `${locale}: “${text}” (#${id})`);
      assert.ok(search(`  ${text.toUpperCase()} `).includes(row), `${locale}: “${text}” in capitals`);
    }
  }
});

test("the connection switch is found while its name is being typed", () => {
  for (const [locale, names] of [
    ["en", ["Let", "Let tools", "let tools on this comp"]],
    ["pl", ["Pozwól", "pozwól narzędziom na tym"]],
  ]) {
    const {pages} = settings(locale);
    for (const name of names) assert.ok(pages(name).includes("tools"), `${locale}: ${name}`);
  }
});

test("a word inside a title on Tools and agents does not add that page to other searches", () => {
  const {pages} = settings("en");
  const addsNothing = (found, word) => assert.ok(found.length && !found.includes("tools"), `${word}: ${found}`);
  for (const word of ["short", "each", "while", "can"]) addsNothing(pages(word), word);
  assert.deepEqual(pages("mcp"), ["tools"], "its word list still finds it");
  assert.deepEqual(pages("everything approve"), ["tools"], "in any order");
  addsNothing(settings("pl").pages("każde"), "każde");
});

test("a word inside a title is found when nothing else is", () => {
  for (const [locale, texts] of [
    ["en", ["approvals", "another", "use Context Tree", "ANOTHER", "tree", "tree context use"]],
    ["pl", ["wszystko", "przez chwilę", "przez chwile", "kolejne", "narzędziom na tym", "narzedziom na tym"]],
  ]) {
    const {pages, noMatch} = settings(locale);
    for (const text of texts) {
      assert.deepEqual(pages(text), ["tools"], `${locale}: ${text}`);
      assert.equal(noMatch(), false, `${locale}: ${text}`);
    }
  }
});

test("the no-match message stays when no title has every word", () => {
  const {pages, noMatch} = settings("en");
  assert.deepEqual(pages("event log"), [], "a link to the event log is a result too");
  assert.equal(noMatch(), false);
  assert.deepEqual(pages("zzz"), []);
  assert.equal(noMatch(), true, "nothing matches at all");
  assert.deepEqual(pages("another zzz"), [], "every word has to match");
  assert.deepEqual(pages("another while"), [], "in one title");
  assert.equal(noMatch(), true);
});

test("what is not shown is not found: Alfred outside macOS, and the access of older hosts", () => {
  for (const locale of localeNames()) {
    // options.js adds the word "alfred" only on macOS.
    assert.deepEqual(settings(locale).pages("alfred"), [], locale);
  }
  assert.deepEqual(settings("en").pages("Read-only access"), []);
  assert.deepEqual(settings("en", {showAll: true}).pages("Read-only access"), ["tools"]);
});

test("every Polish setting title is also found without Polish letters", () => {
  const {panes, search} = settings("pl", {showAll: true});
  const plain = text =>
    text.replace(/[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/g, letter => "acelnoszzACELNOSZZ"["ąćęłńóśźżĄĆĘŁŃÓŚŹŻ".indexOf(letter)]);
  let changed = 0;
  for (const title of panes.flatMap(pane => pane.querySelectorAll(TITLES)).filter(item => item.dataset.i18n)) {
    const text = plain(title.textContent.trim());
    if (text !== title.textContent.trim()) changed++;
    assert.ok(search(text).includes(title.closest("[data-search]")), text);
  }
  assert.ok(changed > 10, `${changed} titles with Polish letters`);
});
