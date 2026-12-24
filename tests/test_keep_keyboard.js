"use strict";

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const vm = require("node:vm");
const {settle} = require("./helpers/firefox");

const WINDOW = 7;

// A page of the extension with the keyboard, in a focused window. The desktop check (tests/desktop) shows what a real
// Firefox does with the calls.
function page({hasFocus = true, windowFocused = true} = {}) {
  const state = {hasFocus, windowFocused, opened: [], timers: []};
  const blur = new Set();
  const activated = new Set();
  const context = vm.createContext({
    document: {hasFocus: () => state.hasFocus},
    window: {
      addEventListener: (_type, listener) => blur.add(listener),
      removeEventListener: (_type, listener) => blur.delete(listener),
      open: (...args) => ({
        focus() {
          state.opened.push(args);
          state.hasFocus = true;
        },
      }),
    },
    browser: {
      tabs: {
        onActivated: {
          addListener: listener => activated.add(listener),
          removeListener: listener => activated.delete(listener),
        },
      },
      windows: {get: async () => ({focused: state.windowFocused})},
    },
    setTimeout: callback => state.timers.push(callback),
  });
  vm.runInContext(readFileSync(join(__dirname, "../extension/keep-keyboard.js"), "utf8"), context);
  return {
    state,
    keep: close => context.keepKeyboard(WINDOW, close),
    blur() {
      state.hasFocus = false;
      for (const listener of [...blur]) listener();
    },
    activate(info) {
      for (const listener of [...activated]) listener({windowId: WINDOW, tabId: 2, ...info});
    },
    listeners: () => blur.size + activated.size,
  };
}

test("closing the current tab takes the keyboard back once Firefox gave it to the next page (#328, #331)", async () => {
  for (const order of [
    ["blur", "activate"],
    ["activate", "blur"],
  ]) {
    const h = page();
    const result = await h.keep(async () => {
      for (const event of order) h[event]();
      await settle();
      return "closed";
    });
    assert.equal(result, "closed");
    assert.deepEqual(h.state.opened, [["", "_self"]]);
    assert.equal(h.listeners(), 0);
  }
});

test("the next page can also get the keyboard shortly after the close, but not later", async () => {
  const h = page();
  await h.keep(async () => {});
  h.activate();
  h.blur();
  await settle();
  assert.equal(h.state.opened.length, 1);

  const late = page();
  await late.keep(async () => {});
  for (const callback of late.state.timers) callback();
  assert.equal(late.listeners(), 0);
  late.activate();
  late.blur();
  await settle();
  assert.deepEqual(late.state.opened, []);
});

test("the keyboard stays where it is when the close did not take it from here", async () => {
  const cases = {
    "it was in the web page": [{hasFocus: false}, h => h.activate()],
    "the closed tab was not the current one": [{}, () => {}],
    "a page asks before it closes": [{}, h => h.blur()],
    "the user went to another tab": [{}, h => [h.blur(), h.activate({previousTabId: 1})]],
    "another window shows another tab": [{}, h => [h.blur(), h.activate({windowId: 8})]],
    "the user went to another window": [{windowFocused: false}, h => [h.blur(), h.activate()]],
  };
  for (const [name, [options, during]] of Object.entries(cases)) {
    const h = page(options);
    await h.keep(async () => during(h));
    await settle();
    assert.deepEqual(h.state.opened, [], name);
  }
});

test("a close that fails still ends the wait for the keyboard", async () => {
  const h = page();
  await assert.rejects(
    h.keep(async () => {
      throw new Error("Tab is gone");
    }),
    /Tab is gone/,
  );
  for (const callback of h.state.timers) callback();
  assert.equal(h.listeners(), 0);
});
