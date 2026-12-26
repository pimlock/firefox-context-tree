"use strict";

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const vm = require("node:vm");
const {settle} = require("./helpers/firefox");

const WINDOW = 7;

// A page of the extension with the keyboard, in a focused window, and a clock that the test moves. The desktop check
// (tests/desktop) shows what a real Firefox does with the calls.
function page({hasFocus = true, windowFocused = true, file = "../extension/keep-keyboard.js"} = {}) {
  const state = {hasFocus, windowFocused, ids: {}, opened: [], now: 1000, latency: 2, timers: []};
  const blur = new Set();
  const activated = new Set();
  const wait = (callback, ms) => state.timers.push({at: state.now + ms, callback});
  const context = vm.createContext({
    document: {hasFocus: () => state.hasFocus},
    performance: {now: () => state.now},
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
      // The background knows the stable IDs of the tabs by their native ones.
      runtime: {sendMessage: async ({stableIdOf}) => state.ids[stableIdOf] ?? null},
      tabs: {
        query: async () => (state.current ? [{id: state.current}] : []),
        onActivated: {
          addListener: listener => activated.add(listener),
          removeListener: listener => activated.delete(listener),
        },
      },
      windows: {
        get: () => new Promise(resolve => wait(() => resolve({focused: state.windowFocused}), state.latency)),
      },
    },
    setTimeout: wait,
  });
  vm.runInContext(readFileSync(join(__dirname, file), "utf8"), context);
  const h = {
    state,
    keep: (close, reopenedId) => context.keepKeyboard(WINDOW, close, reopenedId),
    blur() {
      state.hasFocus = false;
      for (const listener of [...blur]) listener();
    },
    activate(info) {
      for (const listener of [...activated]) listener({windowId: WINDOW, tabId: 2, ...info});
    },
    async pass(ms) {
      const end = state.now + ms;
      for (;;) {
        await settle();
        state.timers.sort((a, b) => a.at - b.at);
        if (!(state.timers[0]?.at <= end)) break;
        const timer = state.timers.shift();
        state.now = Math.max(state.now, timer.at);
        timer.callback();
      }
      state.now = end;
    },
    listeners: () => blur.size + activated.size,
  };
  return h;
}

// Starts a close that takes `ms`, with `during` run meanwhile, and then the switch it makes.
async function slowClose(h, during, ms = 900) {
  let finish;
  const kept = h.keep(
    () =>
      new Promise(resolve => {
        finish = resolve;
      }),
  );
  await during();
  await h.pass(ms);
  h.blur();
  h.activate();
  finish();
  await kept;
  await h.pass(2000);
}

test("closing the current tab takes the keyboard back once Firefox gave it to the next page (#328, #331)", async () => {
  for (const order of [
    ["blur", "activate"],
    ["activate", "blur"],
  ]) {
    const h = page();
    const result = await h.keep(async () => {
      h[order[0]]();
      h.state.now += 30;
      h[order[1]]();
      return "closed";
    });
    await h.pass(50);
    assert.equal(result, "closed");
    assert.deepEqual(h.state.opened, [["", "_self"]]);
    assert.equal(h.listeners(), 0);
  }
});

test("after a close that takes long, the keyboard stays with the next page, also when the user stayed (#328)", async () => {
  for (const [ms, times] of [
    [240, 1],
    [260, 0],
    [900, 0],
  ]) {
    const h = page();
    await slowClose(h, async () => {}, ms);
    assert.equal(h.state.opened.length, times, `the switch comes after ${ms} ms`);
  }
  // The timer that ends the wait can be late.
  const late = page();
  const kept = late.keep(async () => {});
  await late.pass(200);
  late.state.now += 60;
  late.blur();
  late.activate();
  await kept;
  await late.pass(1000);
  assert.deepEqual(late.state.opened, []);
});

test("a user who leaves just before the switch keeps the keyboard there (#328)", async () => {
  for (const [gap, times] of [
    [28, 1],
    [32, 0],
    [60, 0],
    [90, 0],
  ]) {
    for (const [first, second] of [
      ["blur", "activate"],
      ["activate", "blur"],
    ]) {
      const h = page();
      await h.keep(async () => {});
      await h.pass(50);
      h[first]();
      // Without its timers, so that only the times count.
      h.state.now += gap;
      h[second]();
      await h.pass(1000);
      assert.equal(h.state.opened.length, times, `${first}, ${second} ${gap} ms later`);
    }
  }
});

test("an answer that takes less than 100 ms does not count as busy", async () => {
  const h = page();
  h.state.latency = 80;
  await h.keep(async () => {});
  await h.pass(170);
  h.blur();
  h.activate();
  await h.pass(1000);
  assert.equal(h.state.opened.length, 1);
});

test("the next page can also get the keyboard shortly after the close, but not later", async () => {
  const h = page();
  await h.keep(async () => {});
  await h.pass(200);
  h.activate();
  h.blur();
  await h.pass(50);
  assert.equal(h.state.opened.length, 1);

  const late = page();
  await late.keep(async () => {});
  await late.pass(1100);
  assert.equal(late.listeners(), 0);
  late.activate();
  late.blur();
  await late.pass(50);
  assert.deepEqual(late.state.opened, []);
});

test("a user who went elsewhere before the switch keeps the keyboard there (#328)", async () => {
  // Delete on a tab that closes slowly, then Ctrl+L and typing.
  const typing = page();
  await slowClose(typing, async () => {
    await typing.pass(200);
    typing.blur();
  });
  assert.deepEqual(typing.state.opened, []);

  // Delete on another tab, then a click in the page and Ctrl+W there.
  const closing = page();
  await closing.keep(async () => {});
  await closing.pass(100);
  closing.blur();
  await closing.pass(110);
  closing.activate();
  await closing.pass(1000);
  assert.deepEqual(closing.state.opened, []);

  // The switch is there, and the keyboard left only later.
  const after = page();
  await after.keep(async () => {});
  after.activate();
  await after.pass(150);
  after.blur();
  await after.pass(1000);
  assert.deepEqual(after.state.opened, []);
});

test("two events that are far apart are not the switch of a close, also when the timers are late (#328)", async () => {
  const h = page();
  await h.keep(async () => {});
  h.blur();
  h.state.now += 90;
  h.activate();
  await h.pass(1000);
  assert.deepEqual(h.state.opened, []);

  // Firefox has not answered for a while.
  const silent = page();
  silent.state.latency = 5000;
  await silent.keep(async () => {});
  await silent.pass(150);
  silent.state.latency = 2;
  silent.blur();
  silent.activate();
  await silent.pass(1000);
  assert.deepEqual(silent.state.opened, []);
});

test("a busy page or a busy Firefox leaves the keyboard where it is (#328)", async () => {
  // Both events were waiting while nothing ran, so they say nothing about the time between them.
  const stuck = page();
  await stuck.keep(async () => {});
  await stuck.pass(100);
  stuck.state.now += 130;
  stuck.blur();
  stuck.activate();
  await stuck.pass(1000);
  assert.deepEqual(stuck.state.opened, [], "this page was busy");

  const recovered = page();
  await recovered.keep(async () => {});
  await recovered.pass(100);
  recovered.state.now += 130;
  await recovered.pass(1);
  recovered.blur();
  recovered.activate();
  await recovered.pass(1000);
  assert.deepEqual(recovered.state.opened, [], "it has just become free again");

  const slow = page();
  slow.state.latency = 150;
  await slow.keep(async () => {});
  await slow.pass(160);
  slow.state.latency = 2;
  slow.blur();
  slow.activate();
  await slow.pass(1000);
  assert.deepEqual(slow.state.opened, [], "Firefox was busy before");

  const answering = page();
  await answering.keep(async () => {});
  await answering.pass(100);
  answering.state.latency = 400;
  answering.blur();
  answering.activate();
  await answering.pass(1000);
  assert.deepEqual(answering.state.opened, [], "Firefox is busy now");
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
    await h.pass(1100);
    assert.deepEqual(h.state.opened, [], name);
    assert.equal(h.listeners(), 0, name);
  }
});

test("reopening the current tab gives the keyboard back too, but not after another switch (#447)", async () => {
  const reopen = async (events, {gap = 20, wait = 50, latency = 2, id = "gamma", current = 5} = {}) => {
    const h = page();
    h.state.ids = {5: "gamma", 6: "other"};
    h.state.latency = latency;
    await h.keep(async () => {}, id);
    await h.pass(wait);
    const [first, second] = events(h);
    first();
    h.state.now += gap;
    second();
    h.state.current = current;
    await h.pass(1000);
    return h.state.opened.length;
  };
  const shows = info => h => [() => h.blur(), () => h.activate(info)];
  const gamma = {tabId: 5, previousTabId: 1};
  assert.equal(await reopen(shows(gamma)), 1);
  assert.equal(await reopen(h => shows(gamma)(h).reverse()), 1, "in the other order");
  assert.equal(await reopen(shows({tabId: 6, previousTabId: 1})), 0, "the user showed another tab");
  assert.equal(await reopen(shows(gamma), {current: 6}), 0, "the user showed another tab right after it");
  assert.equal(await reopen(shows(gamma), {current: null}), 0, "the window is gone");
  assert.equal(await reopen(shows({tabId: 7, previousTabId: 1})), 0, "the user opened a tab");
  assert.equal(await reopen(shows({tabId: 5})), 0, "a tab closed");
  assert.equal(await reopen(shows(gamma), {gap: 32}), 0, "the user left before the switch");
  assert.equal(await reopen(shows(gamma), {wait: 90}), 1, "within 120 ms of the key press");
  assert.equal(await reopen(shows(gamma), {wait: 110}), 0, "the tab came late");
  assert.equal(await reopen(shows(gamma), {wait: 70, latency: 60}), 0, "the answer came late");
});

test("a close that fails still ends the wait for the keyboard", async () => {
  const h = page();
  await assert.rejects(
    h.keep(async () => {
      throw new Error("Tab is gone");
    }),
    /Tab is gone/,
  );
  await h.pass(1100);
  assert.equal(h.listeners(), 0);
  assert.equal(h.state.timers.length, 0, "it asks Firefox nothing more");
});

test("the Chrome build leaves the keyboard alone, as Chrome never names the previous tab", async () => {
  const h = page({file: "../chrome/keep-keyboard.js"});
  const result = await h.keep(async () => {
    h.blur();
    h.activate();
    return "closed";
  });
  await h.pass(1100);
  assert.equal(result, "closed");
  assert.deepEqual(h.state.opened, []);
  assert.match(readFileSync(join(__dirname, "../chrome/build.mjs"), "utf8"), /"keep-keyboard\.js"/);
});
