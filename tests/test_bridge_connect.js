"use strict";

// Connecting to the native host: the protocol handshake, the errors and states Settings shows, and reconnecting.

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {createFirefox, loadBackground, settle} = require("./helpers/firefox");
const {readMessages} = require("./helpers/i18n");
const {fakePort} = require("./helpers/native");

// Lets the automatic startup connection fail first, so each test drives its own connection.
async function setup(connectNative) {
  const firefox = createFirefox();
  const h = loadBackground(firefox);
  await h.idle();
  await settle();
  firefox.browser.runtime.connectNative = connectNative;
  return h;
}

function assertExplainsRegistration(error) {
  assert.match(error, /`brew install pimlock\/tap\/context-tree`, then run `context-tree setup`/);
  assert.match(error, /"context-tree@pimlock\.github\.io" in allowed_extensions/);
  assert.match(error, /`context-tree doctor`/);
}

test("a missing or mismatched host registration explains the fix", async () => {
  const h = await setup(() => {
    throw new Error("No such native application context_tree");
  });
  const result = await h.call("connectBridge");
  assert.equal(result.ok, false);
  assertExplainsRegistration(result.error);
});

test("Firefox's asynchronous lookup failure gets the same explanation", async () => {
  const port = fakePort();
  const h = await setup(() => port);
  const connection = h.call("connectBridge");
  port.error = {message: "No such native application context_tree"};
  port.onDisconnect.fire(port);
  const result = await connection;
  assert.equal(result.ok, false);
  assertExplainsRegistration(result.error);
});

test("an error reported by the host before it is ready is shown as is", async () => {
  const port = fakePort();
  const h = await setup(() => port);
  const connection = h.call("connectBridge");
  const error = "Another Context Tree host is already running (PID 42).";
  port.onMessage.fire({type: "error", error});
  assert.deepEqual({...(await connection)}, {ok: false, error});
  assert.equal(port.disconnected, true);
});

test("other disconnect errors pass through unchanged", async () => {
  const port = fakePort();
  const h = await setup(() => port);
  const connection = h.call("connectBridge");
  port.error = {message: "An unexpected error occurred"};
  port.onDisconnect.fire(port);
  assert.deepEqual({...(await connection)}, {ok: false, error: "An unexpected error occurred"});
});

// Timers the test runs by hand, so reconnect delays take no time.
function manualTimers() {
  const timers = [];
  return {
    timers,
    globals: {
      setTimeout: (run, ms) => {
        const timer = {run, ms, cleared: false};
        timers.push(timer);
        return timer;
      },
      clearTimeout: timer => {
        if (timer) timer.cleared = true;
      },
    },
    pending: () => timers.filter(timer => !timer.cleared && !timer.fired),
    fire: timer => {
      timer.fired = true;
      timer.run();
    },
  };
}

async function background(globals) {
  const firefox = createFirefox();
  const h = loadBackground(firefox, {globals});
  await h.idle();
  await settle();
  return {firefox, h, status: async () => (await h.message("options.html", {bridge: "status"})).bridge};
}

test("a protocol 3 host is accepted, and a protocol 2 bridge still gets review-ready", async () => {
  const {firefox, h, status} = await background();
  const port = fakePort();
  firefox.browser.runtime.connectNative = () => port;
  const connection = h.call("connectBridge");
  assert.deepEqual(await status(), {state: "starting"});
  port.onMessage.fire({type: "hello", protocols: [2, 3], hostVersion: "1.0.0"});
  assert.deepEqual(port.sent, [{type: "accept", protocol: 3, extensionVersion: "0.0.0"}]);
  port.onMessage.fire({type: "ready", protocol: 3});
  assert.deepEqual({...(await connection)}, {ok: true});
  assert.deepEqual(await status(), {state: "connected", protocol: 3});
  assert.deepEqual(firefox.storage["bridge.v1"], {enabled: true});

  const old = await background();
  const legacy = fakePort();
  old.firefox.browser.runtime.connectNative = () => legacy;
  const legacyConnection = old.h.call("connectBridge");
  legacy.onMessage.fire({type: "hello", protocol: 2});
  legacy.onMessage.fire({type: "ready", protocol: 2});
  assert.deepEqual({...(await legacyConnection)}, {ok: true});
  assert.deepEqual(legacy.sent, [{type: "review-ready", protocol: 2}]);
  legacy.onMessage.fire({id: "1", request: {v: 2, method: "review.pair", digest: "a".repeat(64)}});
  await settle();
  await old.h.idle();
  await settle();
  assert.deepEqual(legacy.sent[1], {id: "1", ok: true, result: {code: "aaaa-aaaa-aaaa-aaaa"}});
});

test("a host with no protocol in common is told which ones this extension speaks, and Settings says what to update", async () => {
  for (const [protocols, state, error] of [
    [[2], "hostOutdated", /brew upgrade context-tree/],
    [[4], "extensionOutdated", /Update the extension/],
  ]) {
    const timers = manualTimers();
    const {firefox, h, status} = await background(timers.globals);
    firefox.storage["bridge.v1"] = {enabled: true};
    const port = fakePort();
    firefox.browser.runtime.connectNative = () => port;
    const connection = h.call("connectBridge");
    port.onMessage.fire({type: "hello", protocols, hostVersion: "9.0.0"});
    const result = await connection;
    assert.match(result.error, error);
    assert.deepEqual(port.sent, [{type: "incompatible", protocols: [2, 3]}]);
    assert.equal(port.disconnected, true);
    await settle();
    assert.equal((await status()).state, state);
    assert.equal((await status()).retryAt, undefined, "updating is the only fix, so it does not retry");
    assert.deepEqual(
      timers.pending().filter(timer => timer.ms !== 6000),
      [],
    );
  }
});

test("another running host is reported with the doctor command's state, and no host's text blames a Firefox profile", async () => {
  const running = "Another Context Tree host is already running (PID 42), probably for another";
  const current = `${running} browser or profile. Close that browser or profile, or stop the process, then reconnect. \`context-tree doctor\` shows details.`;
  for (const [sent, shown] of [
    [current, current],
    // Host 0.24.0 and older.
    [
      `${running} Firefox profile. Close that Firefox window or stop the process, then reconnect. \`context-tree doctor\` shows details.`,
      current,
    ],
    ["Another Context Tree host is already running.", "Another Context Tree host is already running."],
  ]) {
    const {firefox, h, status} = await background();
    const port = fakePort();
    firefox.browser.runtime.connectNative = () => port;
    const connection = h.call("connectBridge");
    port.onMessage.fire({type: "hello", protocols: [3]});
    port.onMessage.fire({type: "error", error: sent});
    const reply = await connection;
    assert.deepEqual([reply.ok, reply.error], [false, shown]);
    await settle();
    const {state, error} = await status();
    assert.deepEqual([state, error], ["anotherHost", shown]);
  }
});

test("Settings says another host may be for any browser or profile, in English and Polish", () => {
  assert.deepEqual(
    ["en", "pl"].map(locale => readMessages(locale).bridgeStateAnotherHost.message),
    [
      "Another Context Tree host is running, probably for another browser or profile.",
      "Działa już inny host Context Tree, prawdopodobnie dla innej przeglądarki lub innego profilu.",
    ],
  );
});

test("after the host goes away it reconnects with growing delays, until the user disconnects", async () => {
  const timers = manualTimers();
  const {firefox, h, status} = await background(timers.globals);
  const ports = [];
  firefox.browser.runtime.connectNative = () => {
    const port = fakePort();
    ports.push(port);
    return port;
  };
  const connected = h.message("options.html", {bridge: "connect"});
  await settle();
  ports[0].onMessage.fire({type: "hello", protocols: [3]});
  ports[0].onMessage.fire({type: "ready", protocol: 3});
  assert.equal((await connected).ok, true);
  ports[0].onDisconnect.fire(ports[0]);
  await settle();
  const delays = [];
  for (let attempt = 1; attempt <= 6; attempt++) {
    const [retry] = timers.pending().filter(timer => timer.ms !== 6000);
    delays.push(retry.ms);
    assert.equal(typeof (await status()).retryAt, "number");
    timers.fire(retry);
    await settle();
    assert.equal(ports.length, attempt + 1);
    const port = ports.at(-1);
    port.error = {message: "No such native application context_tree"};
    port.onDisconnect.fire(port);
    await settle();
    assert.equal((await status()).state, "notInstalled");
  }
  assert.deepEqual(delays, [1000, 2000, 5000, 10000, 30000, 30000]);
  assert.equal((await h.message("options.html", {bridge: "disconnect"})).ok, true);
  assert.deepEqual(
    timers.pending().filter(timer => timer.ms !== 6000),
    [],
  );
  assert.deepEqual(await status(), {state: "off"});
  assert.deepEqual(firefox.storage["bridge.v1"], {enabled: false});

  const restarted = loadBackground(firefox, {globals: timers.globals});
  await restarted.idle();
  await settle();
  assert.equal(ports.length, 7, "a disconnected bridge stays off after a restart");
});

test("without a previous connection, a failed start at launch does not keep retrying", async () => {
  const timers = manualTimers();
  const {status} = await background(timers.globals);
  assert.equal((await status()).state, "failed");
  assert.deepEqual(
    timers.pending().filter(timer => timer.ms !== 6000),
    [],
  );
});

test("without a host, the connection is off until someone asks to connect", async () => {
  const firefox = createFirefox();
  firefox.browser.runtime.connectNative = () => {
    throw new Error("No such native application context_tree");
  };
  const h = loadBackground(firefox, {globals: manualTimers().globals});
  await h.idle();
  await settle();
  const status = async () => (await h.message("options.html", {bridge: "status"})).bridge;
  assert.deepEqual({...(await status())}, {state: "off"}, "nothing to fix for someone who never wanted tools");
  await h.message("options.html", {bridge: "connect"});
  await settle();
  assert.equal((await status()).state, "notInstalled");
});
