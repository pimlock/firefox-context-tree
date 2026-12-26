"use strict";

// Random work with copied tabs. Firefox reports a copy at once, but gives it the stored value of the original only when
// the copied page has answered, which takes as long as the page is busy. Meanwhile, originals and copies move, close,
// reopen and join other contexts. In the end, no two open tabs have one ID, every tab has its name and note, and no
// context has saved an entry of a tab that never was.

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {createClock, createFirefox, loadBackground, tab} = require("./helpers/firefox");

function setup() {
  const firefox = createFirefox({
    clock: createClock(Date.UTC(2026, 2, 1)),
    contexts: {
      work: {id: "work", name: "Work", tabs: ["w0", "w1", "w2"].map((id, index) => tab(id, null, {active: !index}))},
      home: {id: "home", name: "Home", tabs: ["h0", "h1"].map((id, index) => tab(id, null, {active: !index}))},
    },
    live: ["work", "home"],
  });
  firefox.openWindow(["u0", "u1"].map((id, index) => ({...tab(id), active: !index, metadata: {id, parentId: null}})));
  const timers = [];
  const globals = {
    setTimeout: (run, ms) => {
      const timer = {run, at: firefox.clock.now() + (ms ?? 0)};
      timers.push(timer);
      return timer;
    },
    clearTimeout: timer => {
      if (timers.includes(timer)) timers.splice(timers.indexOf(timer), 1);
    },
  };
  const h = {firefox, ...loadBackground(firefox, {globals})};
  // Everything that waits for no timer.
  const quiet = () => new Promise(resolve => setImmediate(resolve));
  h.quiet = quiet;
  const runNext = async end => {
    const next = timers.filter(timer => timer.at <= end).sort((a, b) => a.at - b.at)[0];
    if (!next) return false;
    timers.splice(timers.indexOf(next), 1);
    firefox.clock.set(Math.max(next.at, firefox.clock.now()));
    next.run();
    await quiet();
    return true;
  };
  // Lets `ms` pass, running each timer when it is due.
  h.pass = async ms => {
    await quiet();
    const end = firefox.clock.now() + ms;
    while (await runNext(end));
    firefox.clock.set(end);
  };
  // Sends a request, and lets time pass until it is answered.
  h.ask = async (method, params) => {
    let reply;
    void h.request(method, params).then(answer => {
      reply = answer;
    });
    await quiet();
    for (let waited = 0; !reply && waited < 100; ) {
      if (await runNext(Infinity)) continue;
      // The wait for a closing animation is a real one.
      await new Promise(resolve => setTimeout(resolve, 10));
      waited++;
    }
    assert.ok(reply, `${method} is never answered`);
    return reply;
  };
  return h;
}

async function randomCopies(seed, steps = 14) {
  let state = seed * 7919 + 1;
  const pick = count => {
    state = (state * 48271) % 2147483647;
    return state % count;
  };
  const h = setup();
  const {firefox} = h;
  const {events, browser} = firefox;
  await h.pass(20000);
  const log = [];
  // Native ID -> {name, note, id} of each tab. `id` is unknown for a copy until it was seen.
  const model = new Map();
  for (const [native, {metadata}] of firefox.tabs) model.set(native, {name: null, note: "", id: metadata.id});
  // Native ID of a copy -> what Firefox gives it once the page has answered.
  const late = new Map();
  // Whether the user dragged a copy to another window. It can stay saved as it was then, like any other tab.
  let hasDragged = false;
  // sessionId -> the model of the closed tab.
  const closed = new Map();
  const open = () => [...firefox.tabs.keys()];
  const any = list => list[pick(list.length)];
  const windowIds = () => [...firefox.windows.keys()];
  const nameOf = native => `${native}${late.has(native) ? "(late)" : ""}`;
  const treeOf = async windowId => (await h.ask("tree.get", {windowId})).result;
  const ask = async (method, params) => {
    const reply = await h.ask(method, params);
    assert.equal(reply.ok, true, `seed ${seed}: ${method}: ${reply.error} after ${log.join(", ")}`);
    return reply.result;
  };
  const arrive = native => {
    const {value, url, title} = late.get(native);
    late.delete(native);
    const item = firefox.tabs.get(native);
    if (!item) return;
    const report = changes => events.tabs.onUpdated.fire(native, changes, structuredClone(item));
    if (value) item.metadata = value;
    Object.assign(item, {title});
    report({title});
    Object.assign(item, {url, status: "complete"});
    report({url, status: "loading"});
    report({status: "complete"});
  };
  const moveNative = async (native, windowId) => {
    const {windowId: oldWindowId, index} = firefox.tabs.get(native);
    events.tabs.onDetached.fire(native, {oldWindowId, oldPosition: index});
    await browser.tabs.move(native, {windowId, index: -1});
  };
  const release = async () => {
    if (!h.isHeld) return;
    h.isHeld = false;
    h.run("release()");
    await h.pass(0);
  };

  for (let step = 0; step < steps; step++) {
    const native = any(open());
    const item = firefox.tabs.get(native);
    const canLeave = firefox.windowTabs(item.windowId).length > 1;
    const choice = pick(11);
    if (choice < 3) {
      // Firefox makes an empty tab without a name of a copy that waits itself.
      if (late.has(native) || h.run("undecidedTabs").has(native)) continue;
      const isLate = pick(3) > 0;
      const source = {value: structuredClone(item.metadata), url: item.url, title: item.title};
      const copy = await browser.tabs.duplicate(native, {active: pick(3) === 0});
      const made = firefox.tabs.get(copy.id);
      log.push(`copy of ${nameOf(native)} is ${copy.id}${isLate ? " late" : ""}`);
      model.set(copy.id, {...model.get(native), id: null});
      Object.assign(made, {url: "about:blank", title: "New Tab", status: "loading"});
      if (isLate) delete made.metadata;
      late.set(copy.id, {...source, value: isLate ? source.value : null});
      events.tabs.onCreated.fire(structuredClone(made));
      // The first answers of Firefox come within milliseconds, before anyone can do something else.
      await h.quiet();
      if (!isLate) arrive(copy.id);
    } else if (choice === 3 && late.size) {
      const id = any([...late.keys()]);
      log.push(`${id} arrives`);
      arrive(id);
      await h.quiet();
    } else if (choice === 4 && canLeave) {
      const windowId = any(windowIds().filter(id => id !== item.windowId));
      log.push(`${nameOf(native)} moves to window ${windowId}`);
      if (!model.get(native).id) hasDragged = true;
      await moveNative(native, windowId);
    } else if (choice === 5 && canLeave && !item.active) {
      log.push(`${nameOf(native)} closes`);
      const before = new Set(firefox.recentlyClosed.map(entry => entry.tab?.sessionId));
      await browser.tabs.remove(native);
      const entry = firefox.recentlyClosed.find(({tab: gone}) => gone && !before.has(gone.sessionId));
      // Firefox keeps no tab whose page never came.
      if (late.has(native)) firefox.recentlyClosed.splice(firefox.recentlyClosed.indexOf(entry), 1);
      else closed.set(entry.tab.sessionId, model.get(native));
      late.delete(native);
      model.delete(native);
    } else if (choice === 6 && closed.size) {
      const sessionId = any([...closed.keys()]);
      const entry = firefox.recentlyClosed.find(({tab: gone}) => gone?.sessionId === sessionId);
      if (firefox.windows.has(entry.tab.windowId)) {
        const {tab: back} = await browser.sessions.restore(sessionId);
        log.push(`a closed tab is back as ${back.id}`);
        model.set(back.id, closed.get(sessionId));
        closed.delete(sessionId);
      }
    } else if (choice === 7 && !h.isHeld) {
      const node = (await treeOf(item.windowId)).find(({tabId}) => tabId === native);
      const note = `Note ${step}`;
      log.push(`note of ${nameOf(native)}`);
      await ask("tab.note.set", {windowId: item.windowId, tabId: node.id, note});
      model.get(native).note = note;
    } else if (choice === 8 && !h.isHeld && canLeave) {
      const target = any(windowIds().filter(id => id !== item.windowId));
      const node = (await treeOf(item.windowId)).find(({tabId}) => tabId === native);
      log.push(`Move to… of ${nameOf(native)} to window ${target}`);
      await ask("tab.move", {windowId: item.windowId, targetWindowId: target, tabIds: [node.id]});
    } else if (choice === 9) {
      if (h.isHeld) {
        log.push("the long command ends");
        await release();
      } else {
        log.push("a long command runs");
        h.isHeld = true;
        h.run("var release; var held = new Promise(resolve => { release = resolve; }); void serialize(() => held)");
      }
    } else {
      const ms = [0, 60, 700, 3000][pick(4)];
      log.push(`${ms} ms`);
      await h.pass(ms);
    }
    // Nobody is faster than this.
    await h.pass(250);
  }
  await release();
  for (const id of [...late.keys()]) arrive(id);
  await h.pass(30000);
  for (const windowId of windowIds()) await treeOf(windowId);
  await h.pass(30000);

  const after = `after ${log.join(", ")}`;
  const ids = new Map();
  for (const [native, {metadata}] of firefox.tabs) {
    const expected = model.get(native);
    assert.ok(!ids.has(metadata.id), `seed ${seed}: ${native} and ${ids.get(metadata.id)} have one ID ${after}`);
    ids.set(metadata.id, native);
    assert.equal(metadata.note ?? "", expected.note, `seed ${seed}: the note of ${native} ${after}`);
    if (expected.id) assert.equal(metadata.id, expected.id, `seed ${seed}: the ID of ${native} ${after}`);
  }
  for (const {name, tabs} of Object.values(firefox.storage["contexts.v1"])) {
    for (const {id, url, note} of tabs) {
      if ((hasDragged || note) && url === "about:blank") continue;
      assert.notEqual(url, "about:blank", `seed ${seed}: ${name} has saved an empty tab ${after}`);
      const isKnown = ids.has(id) || [...closed.values()].some(node => node.id === id || node.id === null);
      assert.ok(isKnown, `seed ${seed}: ${name} has saved ${id}, which no tab has ${after}`);
    }
  }
}

test("random work with copies of busy pages: one ID for each open tab, its name and note, and no stray entry (#440)", async () => {
  for (let seed = 0; seed < 250; seed++) await randomCopies(seed);
});

module.exports = {randomCopies};
