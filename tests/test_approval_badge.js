"use strict";

// The toolbar button counts the batches that wait for approval, in every window, until none waits (#27).

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {createFirefox, loadBackground, settle, tab} = require("./helpers/firefox");
const {fakeI18n} = require("./helpers/i18n");
const {connectHost, credentials} = require("./helpers/native");

const ALL = {allContexts: true, contextIds: [], notes: true, parked: true, write: true};
const NONE = ["", "Contexts"];
const ONE = ["1", "Contexts – 1 request is waiting for your approval"];
const TWO = ["2", "Contexts – 2 requests are waiting for your approval"];

async function harness({locale = "en"} = {}) {
  const firefox = createFirefox({
    contexts: {work: {id: "work", name: "SECRET work", tabs: [tab("a", null, {title: "SECRET tab"}), tab("b")]}},
  });
  firefox.browser.i18n = fakeI18n(locale);
  const timers = [];
  const globals = {
    setTimeout: (run, ms) => {
      timers.push({run, ms});
      return timers.length;
    },
    clearTimeout: id => {
      if (id) timers[id - 1].run = () => {};
    },
  };
  const background = loadBackground(firefox, {globals});
  await background.idle();
  await settle();
  const host = await connectHost(firefox, background);
  const settings = async (apiSettings, params = {}) => {
    const reply = await background.message("options.html", {apiSettings, ...params});
    assert.equal(reply.ok, true, reply.error);
    return reply.result;
  };
  const paired = async name => {
    const client = host.client(name, {write: true});
    await client.pair();
    const {id} = (await settings("status")).clients.find(item => item.name === name);
    await settings("approve-pairing", {clientId: id, scopes: ALL, autoApprove: []});
    let keys = 0;
    const submit = async (extra = {}) => {
      const operations = [{type: "note", context: "SECRET work", tabId: "a", note: "SECRET note"}];
      const idempotencyKey = String(++keys).padStart(32, "0");
      const params = {operations, idempotencyKey, reason: "SECRET reason", ...extra};
      return (await client.call("action.submit", params)).result.actionId;
    };
    return {...client, id, submit};
  };
  const shown = async () => {
    await background.idle();
    await settle();
    return [firefox.button.text, firefox.button.title];
  };
  return {firefox, background, host, settings, paired, shown, timers, globals};
}

test("the badge counts waiting batches of every client, without any text from them", async () => {
  const h = await harness();
  assert.deepEqual(await h.shown(), NONE);
  const first = await h.paired("SECRET one");
  assert.deepEqual(await h.shown(), NONE, "a paired client alone is nothing to approve");
  await first.submit();
  assert.deepEqual(await h.shown(), ONE);
  await (await h.paired("SECRET two")).submit();
  assert.deepEqual(await h.shown(), TWO);
  assert.doesNotMatch(JSON.stringify(h.firefox.button), /SECRET/);
  const reply = await h.background.message("contexts.html", {approvalScreen: "waiting"});
  assert.deepEqual(reply, {ok: true, result: 2});
});

const ends = {
  approved: (h, _client, actionId) => h.settings("approve-action", {actionId}),
  rejected: (h, _client, actionId) => h.settings("reject-action", {actionId}),
  "cancelled by the client": (_h, client, actionId) => client.call("action.cancel", {actionId}),
  "rejected because the client was removed": (h, client) => h.settings("revoke-client", {clientId: client.id}),
  "refused because its tabs changed": async (h, _client, actionId) => {
    h.firefox.storage["contexts.v1"].work.tabs[0].url = "https://example.com/other";
    await h.background.message("options.html", {apiSettings: "approve-action", actionId});
  },
};
for (const [end, run] of Object.entries(ends)) {
  test(`the badge goes away when the last batch is ${end}`, async () => {
    const h = await harness();
    const client = await h.paired("Agent");
    const actionId = await client.submit();
    assert.deepEqual(await h.shown(), ONE);
    await run(h, client, actionId);
    assert.deepEqual(await h.shown(), NONE);
  });
}

test("the badge goes away when the client disconnects from a batch it wanted to end with it", async () => {
  const h = await harness();
  const client = await h.paired("Agent");
  const waiting = client.start("action.submit", {
    operations: [{type: "note", context: "SECRET work", tabId: "a", note: "x"}],
    idempotencyKey: "1".repeat(32),
    wait: "approval",
    onDisconnect: "cancel",
  });
  await waiting.progress();
  assert.deepEqual(await h.shown(), ONE);
  waiting.cancel();
  await settle();
  assert.deepEqual(await h.shown(), NONE);
});

test("the badge goes away when a batch expires, also when timers stood still meanwhile", async () => {
  const h = await harness();
  const client = await h.paired("Agent");
  await client.submit();
  assert.deepEqual(await h.shown(), ONE);
  const check = h.timers.at(-1);
  assert.ok(check.ms <= 30000, "checked by the clock, not only when the batch should expire");
  h.firefox.clock.advance(10 * 60 * 1000 + 1);
  check.run();
  assert.deepEqual(await h.shown(), NONE);
});

test("after a restart of Firefox the badge counts only what still waits", async () => {
  const h = await harness();
  await (await h.paired("Agent")).submit();
  await h.shown();
  h.firefox.storage["bridge.v1"] = {enabled: false};
  const restart = async () => {
    for (const key of Object.keys(h.firefox.button)) delete h.firefox.button[key];
    const background = loadBackground(h.firefox, {globals: h.globals});
    await background.idle();
    return h.shown();
  };
  assert.deepEqual(await restart(), ONE);
  h.firefox.clock.advance(10 * 60 * 1000 + 1);
  assert.deepEqual(await restart(), NONE);
});

test("a batch from an old client counts too, and one that runs without asking does not", async () => {
  const h = await harness();
  const {digest} = credentials();
  const operations = [{type: "note", context: "work", tabId: "a", note: "x"}];
  await h.background.socket("action.prepare", {digest, operations});
  assert.deepEqual(await h.shown(), ONE);
  const [record] = [h.firefox.storage["actionAccess.v1"]];
  await h.background.message("options.html", {actionSettings: "reject", id: record.id});
  assert.deepEqual(await h.shown(), NONE);
  const client = await h.paired("Agent");
  await h.settings("update-client", {clientId: client.id, scopes: ALL, autoApprove: ["note"]});
  const seen = [];
  const {setBadgeText} = h.firefox.browser.browserAction;
  h.firefox.browser.browserAction.setBadgeText = async details => {
    seen.push(details.text);
    return setBadgeText(details);
  };
  await client.submit();
  assert.deepEqual(await h.shown(), NONE);
  assert.deepEqual([...new Set(seen)], [""], "it never flashed");
});

test("the title is translated with the right plural form", async () => {
  const h = await harness({locale: "pl"});
  assert.deepEqual(await h.shown(), ["", "Konteksty"]);
  await (await h.paired("Agent")).submit();
  assert.deepEqual(await h.shown(), ["1", "Konteksty – 1 żądanie czeka na Twoje zatwierdzenie"]);
  await (await h.paired("Agent 2")).submit();
  assert.deepEqual(await h.shown(), ["2", "Konteksty – 2 żądania czekają na Twoje zatwierdzenie"]);
});

test("the badge is easy to read, and stands out from Firefox's light and dark toolbars", async () => {
  const h = await harness();
  await h.shown();
  const luminance = hex => {
    const [r, g, b] = [1, 3, 5]
      .map(at => Number.parseInt(hex.slice(at, at + 2), 16) / 255)
      .map(value => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a, b) => {
    const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
    return (high + 0.05) / (low + 0.05);
  };
  const {background, color} = h.firefox.button;
  assert.ok(contrast(color, background) >= 4.5);
  for (const toolbar of ["#f9f9fb", "#ffffff", "#2b2a33", "#1c1b22"]) assert.ok(contrast(background, toolbar) >= 3);
});
