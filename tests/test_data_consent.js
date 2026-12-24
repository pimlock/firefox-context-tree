"use strict";

// Firefox's data permission: paired clients get no tab data without it, a pairing needs it, and people who paired
// tools before it existed are asked once.

const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const {createFirefox, loadBackground, settle, tab} = require("./helpers/firefox");
const {connectHost, credentials, schemaErrors} = require("./helpers/native");

const manifest = JSON.parse(readFileSync(join(__dirname, "..", "extension", "manifest.json"), "utf8"));
const DECLARED = manifest.browser_specific_settings.gecko.data_collection_permissions;
const ALL = {allContexts: true, contextIds: [], notes: true, parked: true, write: true};
const CONSENT_PAGE = "moz-extension://test/options.html#data-consent";
const REFUSED = /Firefox does not allow Context Tree to share tabs with paired tools/;
const digestOf = token => createHash("sha256").update(token).digest("hex");

// A browser in which a tool was paired before the update that asks for the permission.
async function harness({granted = [], paired = true, storage = {}} = {}) {
  const token = credentials().token;
  const client = {
    id: "c".repeat(32),
    name: "Command line",
    digest: digestOf(token),
    state: "paired",
    write: true,
    scopes: ALL,
    autoApprove: ["note"],
    createdAt: 1,
  };
  const firefox = createFirefox({
    dataPermissions: granted,
    live: ["reviews"],
    contexts: {
      reviews: {id: "reviews", name: "PR reviews", tabs: [tab("t1", null, {title: "Fix login", note: "secret"})]},
    },
    storage: {"bridge.v1": {enabled: true}, ...(paired && {"apiClients.v1": {[client.id]: client}}), ...storage},
  });
  const h = loadBackground(firefox);
  await h.idle();
  await settle();
  const host = await connectHost(firefox, h);
  const call = (method, params = {}) => host.request(method, params, {auth: token}).then(({response}) => response);
  const settings = (apiSettings, params = {}) => h.message("options.html", {apiSettings, ...params});
  const asked = () => [...firefox.tabs.values()].filter(item => item.url === CONSENT_PAGE).length;
  return {firefox, h, host, call, settings, asked, token, client};
}

const operations = [{type: "note", context: "reviews", tabId: "t1", note: "changed"}];
const DATA_REQUESTS = [
  ["context.list"],
  ["context.get", {context: "reviews"}],
  ["context.open", {context: "reviews"}],
  ["tab.search", {query: "login"}],
  ["tab.focus", {context: "reviews", tabId: "t1"}],
  ["action.submit", {operations, idempotencyKey: "1".repeat(32)}],
  ["action.wait", {actionId: "a".repeat(32), waitMs: 0}],
  ["action.get", {actionId: "a".repeat(32)}],
  ["action.cancel", {actionId: "a".repeat(32)}],
];

test("the manifest requires no data, and offers exactly the kinds that clients can read", async () => {
  assert.deepEqual(DECLARED, {required: ["none"], optional: ["browsingActivity", "websiteContent"]});
  const {h} = await harness();
  assert.deepEqual([...h.run("DataConsent.types")], DECLARED.optional);
});

test("without the permission every request for a client's data is refused with one clear error", async () => {
  const {call, h, host} = await harness();
  const methods = Object.keys(h.run("API_METHODS"));
  const open = ["client.pair", "client.status", "system.describe"];
  assert.deepEqual([...DATA_REQUESTS.map(([method]) => method), ...open].sort(), methods.sort());
  for (const [method, params] of DATA_REQUESTS) {
    const response = await call(method, params);
    assert.equal(response.ok, false, method);
    assert.equal(response.error.code, "forbidden", method);
    assert.match(response.error.message, REFUSED, method);
    assert.deepEqual(schemaErrors(method, response), [], method);
  }
  assert.equal((await h.request("tab.note.get", {contextId: "reviews", tabId: "t1"})).result.note, "secret");
  const status = await call("client.status");
  assert.equal(status.result.state, "paired", "the pairing itself is kept");
  assert.equal(status.result.dataAllowed, false, "and its status says why it gets nothing");
  assert.deepEqual(schemaErrors("client.status", status), []);
  assert.doesNotMatch(JSON.stringify(host.port.sent), /PR reviews|Fix login|example\.com|secret/);
});

test("one of the two kinds is not enough", async () => {
  const {call} = await harness({granted: ["browsingActivity"]});
  assert.match((await call("context.list")).error.message, REFUSED);
});

test("with the permission clients read as before, and removing it stops them at once", async () => {
  const {firefox, call, settings, asked} = await harness({granted: DECLARED.optional});
  assert.equal((await call("context.list")).result.contexts[0].name, "PR reviews");
  assert.equal("dataAllowed" in (await call("client.status")).result, false);
  firefox.granted.data = [];
  assert.match((await call("context.list")).error.message, REFUSED);
  assert.equal((await settings("status")).result.clients.length, 1);
  firefox.granted.data = DECLARED.optional;
  assert.equal((await call("context.list")).ok, true);
  assert.equal(asked(), 1);
});

test("a permission removed while a request runs or waits keeps its answer in Firefox", async () => {
  const {firefox, h, host, token} = await harness({granted: DECLARED.optional});
  const waiting = host.start(
    "action.submit",
    {
      operations: [{type: "close", context: "reviews", tabIds: ["t1"]}],
      idempotencyKey: "2".repeat(32),
      wait: "approval",
      waitMs: 60000,
    },
    {auth: token},
  );
  const {progress} = await waiting.progress();
  firefox.granted.data = [];
  await h.message("options.html", {apiSettings: "reject-action", actionId: progress.actionId});
  assert.match((await waiting.reply).response.error.message, REFUSED);

  firefox.granted.data = DECLARED.optional;
  const {getAll} = firefox.browser.permissions;
  let checks = 0;
  // Gone after the first check, while the contexts are read.
  firefox.browser.permissions.getAll = async () => {
    const answer = await getAll();
    if (++checks === 2) firefox.granted.data = [];
    return answer;
  };
  const {response} = await host.request("context.list", {}, {auth: token});
  assert.match(response.error.message, REFUSED);
  assert.ok(checks > 2);
});

test("an answer that was already read stays in Firefox when the permission goes away meanwhile", async () => {
  const {token} = credentials();
  const grant = {digest: digestOf(token), allContexts: true, contextIds: [], includeNotes: true};
  const {firefox, h, call} = await harness({granted: DECLARED.optional, storage: {"reviewAccess.v1": {grant}}});
  const {query} = firefox.browser.tabs;
  let reads = 0;
  // Every check before the reading has passed by now.
  firefox.browser.tabs.query = async (...args) => {
    reads++;
    firefox.granted.data = [];
    return query(...args);
  };
  assert.match((await call("context.list")).error.message, REFUSED);
  assert.ok(reads > 0);
  firefox.granted.data = DECLARED.optional;
  reads = 0;
  assert.match((await h.socket("review.tabs", {token})).error, REFUSED);
  assert.ok(reads > 0);
});

test("a pairing is not made without the permission, and can be approved again", async () => {
  const {firefox, host, settings} = await harness({paired: false});
  const tool = host.client("Alfred");
  await tool.pair();
  const [{id}] = (await settings("status")).result.clients;
  const refused = await settings("approve-pairing", {clientId: id, scopes: ALL});
  assert.equal(refused.code, "dataNotAllowed");
  assert.equal((await tool.call("client.status")).result.state, "pending");
  firefox.granted.data = DECLARED.optional;
  assert.equal((await settings("approve-pairing", {clientId: id, scopes: ALL})).ok, true);
  assert.equal((await tool.call("context.list")).ok, true);
});

test("protocol 2 clients follow the same rule", async () => {
  const {token} = credentials();
  const grant = {digest: digestOf(token), allContexts: true, contextIds: [], includeNotes: true};
  const {firefox, h, asked} = await harness({paired: false, storage: {"reviewAccess.v1": {grant}}});
  const requests = [
    ["review.tabs", {token}],
    ["review.focus", {token, contextId: "reviews", tabId: "t1"}],
    ["action.prepare", {digest: "a".repeat(64), operations}],
    ["action.status", {id: "a".repeat(32), token}],
    ["action.execute", {id: "a".repeat(32), token}],
  ];
  for (const [method, fields] of requests) {
    const reply = await h.socket(method, fields);
    assert.equal(reply.ok, false, method);
    assert.match(reply.error, REFUSED, method);
  }
  await settle();
  assert.equal(asked(), 1);

  assert.equal((await h.socket("review.pair", {digest: "b".repeat(64)})).ok, true);
  const approve = {reviewSettings: "approve", digest: "b".repeat(64), allContexts: true};
  assert.equal((await h.message("options.html", approve)).code, "dataNotAllowed");
  firefox.granted.data = DECLARED.optional;
  assert.equal((await h.socket("review.tabs", {token})).ok, true);
  assert.equal((await h.message("options.html", approve)).ok, true);
});

test("someone with tools paired before the update is asked once, when a tool first asks for data", async () => {
  const {firefox, call, host, asked} = await harness();
  assert.equal(asked(), 0, "nothing opens by itself after the update");
  await call("client.status");
  await host.client("Stranger").call("context.list");
  await settle();
  assert.equal(asked(), 0, "a tool that is not paired opens nothing");
  await Promise.all([call("context.list"), call("tab.search", {query: "login"})]);
  await settle();
  assert.equal(asked(), 1);
  const page = [...firefox.tabs.values()].find(item => item.url === CONSENT_PAGE);
  assert.equal(page.active, false, "it does not interrupt what the user does");
  assert.deepEqual(firefox.storage["dataConsent.v1"], {refused: false, askedBy: "Command line"});
  for (const [id, item] of firefox.tabs) if (item.url === CONSENT_PAGE) firefox.tabs.delete(id);
  await call("context.list");
  await settle();
  assert.equal(asked(), 0, "closing the page is an answer");
});

test("the name of the tool that asked is shown without direction marks, also one stored before (#373)", async () => {
  const name = "Agent\u202e one\u0007";
  const {firefox, h, call} = await harness();
  Object.values(firefox.storage["apiClients.v1"])[0].name = name;
  await call("context.list");
  await settle();
  assert.equal(firefox.storage["dataConsent.v1"].askedBy, "Agent one");
  firefox.storage["dataConsent.v1"].askedBy = name;
  assert.equal(await h.run("DataConsent.status().then(({askedBy}) => askedBy)"), "Agent one");
});

test("a page that could not open is tried again with the next request", async () => {
  const {firefox, call, asked} = await harness();
  const {create} = firefox.browser.tabs;
  firefox.browser.tabs.create = async () => {
    throw new Error("No window");
  };
  assert.match((await call("context.list")).error.message, REFUSED);
  await settle();
  firefox.browser.tabs.create = create;
  await call("context.list");
  await settle();
  assert.equal(asked(), 1);
});

test("a browser without data permissions keeps working as before", async () => {
  const {call, host, settings, asked} = await harness({granted: null});
  assert.equal((await call("context.list")).ok, true);
  const tool = host.client("Alfred");
  await tool.pair();
  const {id} = (await settings("status")).result.clients.find(client => client.state === "pending");
  assert.equal((await settings("approve-pairing", {clientId: id, scopes: ALL})).ok, true);
  assert.equal(asked(), 0);
});

test("tools are blocked only while one is paired, or waits to be paired after a refusal", async () => {
  const soon = Date.now() + 60000;
  const pending = {id: "p", state: "pending", expiresAt: soon};
  const status = async (storage, granted = []) => {
    const {h} = await harness({paired: false, granted, storage});
    return structuredClone(await h.run("DataConsent.status()"));
  };
  const refused = {"dataConsent.v1": {refused: true}};
  assert.equal((await status({...refused})).blocked, false, "the refused tool was rejected or removed");
  assert.equal((await status({"apiClients.v1": {p: pending}})).blocked, false, "nobody said no yet");
  const waiting = await status({...refused, "apiClients.v1": {p: pending}});
  assert.deepEqual([waiting.blocked, waiting.until], [true, soon]);
  assert.equal((await status({...refused, "apiClients.v1": {p: {...pending, expiresAt: 1}}})).blocked, false);
  assert.equal((await status({...refused, "reviewAccess.v1": {pending: {expiresAt: soon}}})).blocked, true);
  assert.equal((await status({"apiClients.v1": {c: {state: "paired"}}})).blocked, true);
  assert.equal((await status({"apiClients.v1": {c: {state: "paired"}}}, DECLARED.optional)).blocked, false);
});

test("the palette leads to the page that opened by itself, or opens the button", async () => {
  const {firefox, h, call} = await harness();
  for (const win of firefox.windows.values()) win.focused = true;
  let buttons = 0;
  h.sandbox.openButton = () => buttons++;
  await h.run("DataConsent.show(openButton)");
  assert.equal(buttons, 1);
  await call("context.list");
  await settle();
  const page = [...firefox.tabs.values()].find(item => item.url === CONSENT_PAGE);
  const count = firefox.tabs.size;
  await h.run("DataConsent.show(openButton)");
  assert.equal(buttons, 1);
  assert.equal(firefox.tabs.get(page.id).active, true);
  assert.equal(firefox.tabs.size, count);
});

// ---------- Connecting ----------

async function connectsAtStart(storage) {
  const firefox = createFirefox({storage});
  let connections = 0;
  firefox.browser.runtime.connectNative = () => {
    connections++;
    throw new Error("No such native application context_tree");
  };
  const h = loadBackground(firefox, {globals: {setTimeout: () => 0, clearTimeout: () => {}}});
  await h.idle();
  await settle();
  return {connections, enabled: firefox.storage["bridge.v1"]?.enabled};
}

test("Firefox starts the native host only for someone who turned the connection on or paired a tool", async () => {
  const client = {id: "c", state: "paired", digest: "d", scopes: ALL};
  assert.deepEqual(await connectsAtStart({}), {connections: 0, enabled: undefined});
  assert.deepEqual(await connectsAtStart({"bridge.v1": {enabled: true}}), {connections: 1, enabled: true});
  assert.deepEqual(await connectsAtStart({"bridge.v1": {enabled: false}}), {connections: 0, enabled: false});
  // Versions that connected by themselves did not always store the choice.
  assert.deepEqual(await connectsAtStart({"apiClients.v1": {c: client}}), {connections: 1, enabled: true});
  assert.deepEqual(await connectsAtStart({"reviewAccess.v1": {grant: {digest: "d"}}}), {connections: 1, enabled: true});
  const off = {"apiClients.v1": {c: client}, "bridge.v1": {enabled: false}};
  assert.deepEqual(await connectsAtStart(off), {connections: 0, enabled: false});
});
