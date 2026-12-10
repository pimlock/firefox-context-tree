"use strict";

// Errors shown when Connect local clients fails, exercised through connectBridge().

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {FakeEvent, createFirefox, loadBackground, settle} = require("./helpers/firefox");

function fakePort() {
  const port = {
    error: null,
    sent: [],
    disconnected: false,
    onMessage: new FakeEvent(),
    onDisconnect: new FakeEvent(),
    postMessage: message => port.sent.push(message),
    disconnect: () => {
      port.disconnected = true;
    },
  };
  return port;
}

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
  assert.match(error, /uv run bridge\/bridge\.py install/);
  assert.match(error, /"context-tree@pimlock\.github\.io" in allowed_extensions/);
  assert.match(error, /uv run bridge\/bridge\.py doctor/);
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
