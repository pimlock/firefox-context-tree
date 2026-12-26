"use strict";

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const vm = require("node:vm");
const {sessionStorage} = require("./helpers/session-storage");

const DAY = 24 * 60 * 60 * 1000;

async function page(session = {}) {
  let onChanged;
  const state = {now: 1000, clock: 5000, session};
  const context = vm.createContext({
    setTimeout: (run, ms) => {
      state.timer = {run, ms};
    },
    clearTimeout: () => {
      state.timer = null;
    },
    Date: {now: () => state.now},
    performance: {now: () => state.clock},
    browser: {
      storage: {
        onChanged: {addListener: listener => (onChanged = listener)},
        // storage.local is not there, so nothing can be stored for good.
        session: sessionStorage(session),
      },
    },
  });
  vm.runInContext(readFileSync(join(__dirname, "../extension/drafts.js"), "utf8"), context);
  await vm.runInContext("Drafts.ready", context);
  const open = (...args) => {
    context.args = args;
    return vm.runInContext("openDraft(...args)", context);
  };
  return {state, open, changed: changes => onChanged(changes, "session")};
}

test("unchanged and empty text is no draft", async () => {
  const {open, state} = await page();
  const draft = open("note:tab:a", "Old");
  draft.typed("Old!");
  assert.equal(Object.keys(state.session).length, 1);
  draft.typed("Old ");
  assert.deepEqual(state.session, {});
  draft.typed("Old!");
  draft.typed("");
  assert.deepEqual(state.session, {});
});

test("a draft goes away after a day, also from the memory", async () => {
  const {open, state} = await page();
  open("note:tab:a", "").typed("long");
  state.now += DAY;
  assert.equal(open("note:tab:a", "").text, "long");
  state.now += 1;
  assert.equal(open("note:tab:b", "").text, "");
  assert.deepEqual(state.session, {});
});

test("the background drops a draft after a day, also when no palette opens", async () => {
  const session = {};
  const {state, changed} = await page(session);
  assert.equal(state.timer, null);
  session["draft:note:tab:a"] = {text: "x", saved: "", at: state.now};
  changed({"draft:note:tab:a": {newValue: session["draft:note:tab:a"]}});
  assert.ok(state.timer.ms >= DAY);
  state.now += state.timer.ms;
  state.timer.run();
  assert.deepEqual([session, state.timer], [{}, null]);
});

test("a page that opens later drops old drafts, and other entries stay", async () => {
  const session = {"draft:note:tab:a": {text: "x", saved: "", at: 1000 - DAY - 1}, other: 1};
  await page(session);
  assert.deepEqual(session, {other: 1});
});

test("a draft typed in another window is offered here", async () => {
  const {open, changed} = await page();
  changed({"draft:note:tab:a": {newValue: {text: "there", saved: "", at: 1000}}});
  assert.equal(open("note:tab:a", "").text, "there");
  changed({"draft:note:tab:a": {oldValue: {}}});
  assert.equal(open("note:tab:a", "").text, "");
});

test("a page title that changes is no change of the name", async () => {
  const {open} = await page();
  open("name:tab:a", "", "(1) Inbox").typed("Mail");
  const draft = open("name:tab:a", "", "(2) Inbox");
  assert.deepEqual([draft.text, draft.offered], ["Mail", null]);
});

test("an offered draft survives typing that is taken back, and Cancel", async () => {
  const {open} = await page();
  open("note:tab:a", "Old").typed("Mine");
  const draft = open("note:tab:a", "Theirs");
  draft.typed("Theirs!");
  draft.typed("Theirs");
  assert.equal(open("note:tab:a", "Theirs").offered, "Mine");
  draft.typed("Theirs!");
  draft.cancel();
  assert.equal(open("note:tab:a", "Theirs").offered, "Mine");
});

test("Cancel gives up the text in the field", async () => {
  const {open, state} = await page();
  const draft = open("note:tab:a", "Old");
  draft.typed("Mine");
  draft.cancel();
  assert.deepEqual(state.session, {});
});

test("a save that fails keeps the draft", async () => {
  const {open} = await page();
  const draft = open("note:tab:a", "Old");
  draft.typed("Mine");
  const failing = draft.saving(async () => {
    assert.equal(open("note:tab:a", "Old").text, "Old", "removed first: archiving closes the window");
    throw new Error("no");
  });
  await assert.rejects(failing, /no/);
  assert.equal(open("note:tab:a", "Old").text, "Mine");
});

test("saving other text keeps a draft that was offered and not used", async () => {
  const {open} = await page();
  open("note:tab:a", "Old").typed("Mine");
  const draft = open("note:tab:a", "Theirs");
  draft.typed("Theirs, edited");
  await draft.saving(async () => {});
  assert.equal(open("note:tab:a", "Theirs, edited").offered, "Mine");
});

test("an Enter is too early until the draft can have been seen", async () => {
  const {open, state} = await page();
  const enter = (extra = {}) => ({timeStamp: state.clock, ...extra});
  const typed = open("name:tab:a", "", "Page");
  typed.typed("Mine");
  assert.equal(typed.isTooEarly(enter()), false, "typed just now");
  const reopen = (saved = "") => open("name:tab:a", saved, saved || "Page");
  let draft = reopen();
  assert.equal(draft.isTooEarly(enter()), true);
  state.clock += 599;
  assert.equal(draft.isTooEarly(enter()), true);
  state.clock += 1;
  assert.equal(draft.isTooEarly(enter()), false);
  assert.equal(draft.isTooEarly(enter({repeat: true})), true, "still held down");
  draft = reopen();
  draft.seen();
  assert.equal(draft.isTooEarly(enter()), false, "after a click");
  draft = reopen();
  draft.typed("Mine too");
  assert.equal(draft.isTooEarly(enter()), false, "after typing");
  draft = reopen("Theirs");
  assert.equal(draft.isTooEarly(enter()), false, "the field shows the saved name");
  draft.use();
  assert.equal(draft.isTooEarly(enter()), true, "the second half of an Enter on Use it");
});

test("a draft that was saved elsewhere meanwhile is not offered", async () => {
  const {open, state} = await page();
  open("note:tab:a", "Old").typed("Mine");
  const draft = open("note:tab:a", "Mine");
  assert.deepEqual([draft.text, draft.isUnsaved, draft.offered, state.session], ["Mine", false, null, {}]);
});
