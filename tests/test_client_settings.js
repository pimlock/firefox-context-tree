"use strict";

// Settings pages for protocol 3: pairing requests and paired clients, the approval queue, the local connection's
// state with commands to copy, and the palette commands that lead to them.

const assert = require("node:assert/strict");
const {test} = require("node:test");
const vm = require("node:vm");
const {source} = require("./helpers/firefox");
const {pageContext} = require("./helpers/i18n");

class Element {
  constructor(tag = "div") {
    this.tagName = tag;
    this.children = [];
    this.hidden = false;
    this.checked = false;
    this.textContent = "";
  }
  append(...children) {
    this.children.push(...children);
  }
  replaceChildren(...children) {
    this.children = children;
  }
}

const walk = element => [element, ...(element.children ?? []).flatMap(child => walk(child))];
const text = element =>
  walk(element)
    .map(item => (typeof item === "string" ? item : item.textContent))
    .join(" ");
const button = (element, label) => walk(element).find(item => item.tagName === "button" && item.textContent === label);
const checkbox = (element, label) =>
  walk(element)
    .find(item => item.tagName === "label" && item.children.includes(label))
    ?.children.find(item => item.tagName === "input");

function page(files, browser, document = {}) {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const sandbox = pageContext({
    document: {getElementById: get, createElement: tag => new Element(tag), ...document},
    browser,
    navigator: browser.navigator,
    setTimeout: () => 0,
    clearTimeout: () => {},
  });
  for (const file of files) vm.runInContext(source(file), sandbox);
  return {get, sandbox};
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test("a pairing request shows its code and access choices, and approving sends exactly the chosen scopes", async () => {
  const messages = [];
  const state = {
    clients: [
      {id: "c1", name: "Claude Code", state: "pending", code: "0123-4567-89ab-cdef", write: true, expiresAt: 1e15},
      {
        id: "c2",
        name: "Alfred",
        state: "paired",
        code: "x",
        scopes: {allContexts: false, contextIds: ["a"], notes: true, parked: false, write: false},
      },
    ],
    actions: [],
    contexts: [
      {id: "b", name: "Zeta"},
      {id: "a", name: "Alpha"},
    ],
  };
  const browser = {
    runtime: {
      sendMessage: async message => {
        messages.push(structuredClone(message));
        return {ok: true, result: message.apiSettings === "status" ? structuredClone(state) : {}};
      },
    },
    storage: {onChanged: {addListener: () => {}}},
  };
  const {get} = page(["action-settings.js", "client-settings.js"], browser);
  await settle();
  const [pairing] = get("client-pairings").children;
  assert.match(text(pairing), /Claude Code/);
  assert.match(text(pairing), /Pairing code: 0123-4567-89ab-cdef/);
  assert.match(text(pairing), /It asks to read and to propose changes/);
  assert.equal(get("clients-badge").textContent, "1 waiting");
  checkbox(pairing, "Alpha").checked = true;
  checkbox(pairing, "Allow reading tab notes").checked = true;
  assert.equal(checkbox(pairing, "May propose changes to these contexts").checked, true, "write as requested");
  await button(pairing, "Approve pairing").onclick();
  assert.deepEqual(
    messages.find(message => message.apiSettings === "approve-pairing"),
    {
      apiSettings: "approve-pairing",
      clientId: "c1",
      scopes: {allContexts: false, contextIds: ["a"], parked: false, notes: true, write: true},
    },
  );
  assert.equal(get("clients-status").textContent, "Claude Code is paired.");

  const [paired] = get("client-list").children;
  assert.match(text(paired), /1 context · open contexts only · notes · read only/);
  await button(paired, "Revoke").onclick();
  assert.deepEqual(messages.at(-2), {apiSettings: "revoke-client", clientId: "c2"});
  assert.equal(get("clients-status").textContent, "Access for Alfred revoked.");
});

test("unsaved access choices survive updates, and a request for more access starts from the current access", async () => {
  const read = {allContexts: false, contextIds: ["a"], notes: true, parked: false, write: false};
  const state = {
    clients: [
      {id: "c2", name: "Alfred", state: "paired", code: "x", scopes: read},
      {
        id: "c3",
        name: "Alfred",
        state: "pending",
        code: "0123-4567-89ab-cdef",
        write: true,
        replaces: "c2",
        expiresAt: 1e15,
      },
    ],
    actions: [],
    contexts: [
      {id: "b", name: "Zeta"},
      {id: "a", name: "Alpha"},
    ],
  };
  let changed;
  const browser = {
    runtime: {sendMessage: async () => ({ok: true, result: structuredClone(state)})},
    storage: {onChanged: {addListener: listener => (changed = listener)}},
  };
  const {get} = page(["action-settings.js", "client-settings.js"], browser);
  await settle();
  const [request] = get("client-pairings").children;
  assert.match(text(request), /It already has: 1 context · open contexts only · notes · read only/);
  assert.deepEqual(
    ["Alpha", "Zeta", "Allow reading tab notes", "May propose changes to these contexts"].map(
      label => checkbox(request, label).checked,
    ),
    [true, false, true, true],
  );
  const [paired] = get("client-list").children;
  checkbox(request, "Zeta").checked = true;
  checkbox(paired, "Allow reading tab notes").checked = false;

  changed({"apiActions.v1": {}});
  await settle();
  assert.equal(get("client-pairings").children[0], request);
  assert.equal(get("client-list").children[0], paired);
  assert.equal(checkbox(request, "Zeta").checked, true);
  assert.equal(checkbox(paired, "Allow reading tab notes").checked, false);

  state.clients[0] = {...state.clients[0], scopes: {...read, notes: false}};
  changed({"apiClients.v1": {}});
  await settle();
  assert.notEqual(get("client-list").children[0], paired, "a client changed elsewhere shows its new access");
});

test("the approval queue names the client and its reason, and says that approving runs the batch now", async () => {
  const messages = [];
  const record = {
    id: "a1",
    clientName: "Claude Code",
    reason: "Close merged PRs",
    code: "4f2a-91c0",
    expiresAt: Date.now() + 60000,
    snapshots: [{id: "c", name: "PR reviews"}],
    steps: [
      {
        operation: {type: "close", contextId: "c", tabIds: ["t1"]},
        before: [{id: "c", tabs: [{id: "t1", title: "Fix login"}]}],
        tabs: [{id: "t1", title: "Fix login", url: "https://example.com/pull/12"}],
      },
    ],
  };
  let result = {state: "succeeded"};
  const browser = {
    runtime: {
      sendMessage: async message => {
        messages.push(structuredClone(message));
        if (message.apiSettings === "status") return {ok: true, result: {clients: [], actions: [record], contexts: []}};
        if (message.apiSettings === "approve-action") return {ok: true, result};
        return {ok: true, result: {}};
      },
    },
    storage: {onChanged: {addListener: () => {}}},
  };
  const {get} = page(["action-settings.js", "client-settings.js"], browser);
  await settle();
  const [card] = get("action-queue").children;
  assert.match(text(card), /Proposed by Claude Code/);
  assert.match(text(card), /Reason given: Close merged PRs/);
  assert.match(text(card), /4f2a-91c0/);
  assert.match(text(card), /Close 1 tab in "PR reviews"/);
  assert.match(text(card), /Approving runs this now/);
  assert.doesNotMatch(text(card), /\.\./, "no double period after the time (#89)");
  await button(card, "Approve and run now").onclick();
  assert.deepEqual(messages.at(-2), {apiSettings: "approve-action", actionId: "a1"});
  assert.equal(get("action-status").textContent, "Approved and done.", "shown on the approval screen too");
  result = {state: "failed", error: {message: "Boom."}};
  await button(get("action-queue").children[0], "Approve and run now").onclick();
  assert.equal(get("action-status").textContent, "Approved, but it stopped: Boom.");
  await button(get("action-queue").children[0], "Reject request").onclick();
  assert.deepEqual(messages.at(-2), {apiSettings: "reject-action", actionId: "a1"});
  assert.equal(get("action-status").textContent, "Request rejected.");
});

test("a batch that takes another's place in the queue cannot be approved by a click meant for the old one", async () => {
  const card = id => ({
    id,
    clientName: "Agent",
    code: `${id}00-0000`,
    expiresAt: Date.now() + 60000,
    snapshots: [{id: "c", name: "PR reviews"}],
    steps: [
      {
        operation: {type: "close", contextId: "c", tabIds: ["t1"]},
        before: [{id: "c", tabs: [{id: "t1", title: "Fix login"}]}],
        tabs: [{id: "t1", title: "Fix login", url: "https://example.com/pull/12"}],
      },
    ],
  });
  let actions = [card("a1")];
  let changed;
  const timers = [];
  const browser = {
    runtime: {
      sendMessage: async message => {
        if (message.apiSettings === "status") return {ok: true, result: {clients: [], actions, contexts: []}};
        return {ok: true, result: {}};
      },
    },
    storage: {onChanged: {addListener: listener => (changed = listener)}},
  };
  const {get, sandbox} = page(["action-settings.js", "client-settings.js"], browser);
  sandbox.setTimeout = (run, ms) => timers.push({run, ms});
  await settle();
  const [first] = get("action-queue").children;
  assert.equal(button(first, "Approve and run now").disabled, undefined, "the first card can be approved at once");

  changed({"apiActions.v1": {}});
  await settle();
  assert.equal(get("action-queue").children[0], first, "an unchanged card stays the same element");

  actions = [card("b2")];
  changed({"apiActions.v1": {}});
  await settle();
  const [replacement] = get("action-queue").children;
  assert.match(text(replacement), /b200-0000/);
  for (const label of ["Approve and run now", "Reject request"]) {
    assert.equal(button(replacement, label).disabled, true, label);
  }
  const arm = timers.find(timer => timer.ms === 1000);
  assert.ok(arm, "the buttons wake after a second");
  arm.run();
  assert.equal(button(replacement, "Approve and run now").disabled, false);
});

test("the local connection shows its state with the commands that fix it, and can be disconnected", async () => {
  const copied = [];
  let bridge = {state: "notInstalled", error: "Firefox could not find a Context Tree host.", retryAt: Date.now()};
  let listener;
  const messages = [];
  const browser = {
    runtime: {
      sendMessage: async message => {
        messages.push(message);
        if (message.bridge === "status") return {ok: true, connected: bridge.state === "connected", bridge};
        if (message.bridge === "disconnect") bridge = {state: "off"};
        return {ok: true};
      },
      onMessage: {
        addListener: callback => {
          listener = callback;
        },
      },
      getPlatformInfo: async () => ({os: "mac"}),
    },
    commands: {getAll: async () => []},
    storage: {local: {get: async () => ({})}, onChanged: {addListener: () => {}}},
    navigator: {clipboard: {writeText: async value => copied.push(value)}},
  };
  const {get} = page(["shortcuts.js", "options.js"], browser, {querySelectorAll: () => [], addEventListener: () => {}});
  await settle();
  assert.equal(get("bridge-badge").textContent, "Not installed");
  assert.match(get("bridge-state").textContent, /not installed/);
  assert.match(get("bridge-state").textContent, /Trying again at/);
  assert.equal(get("bridge-help").hidden, false);
  const commands = get("bridge-commands").children.map(row => row.children[0].textContent);
  assert.deepEqual(commands, ["brew install pimlock/tap/context-tree", "context-tree install"]);
  await get("bridge-commands").children[1].children[1].onclick();
  assert.deepEqual(copied, ["context-tree install"]);
  assert.equal(get("bridge-commands").children[1].children[1].textContent, "Copied");

  listener({bridgeState: {state: "failed", error: "The local host disconnected."}});
  assert.deepEqual(
    get("bridge-commands").children.map(row => row.children[0].textContent),
    ["context-tree doctor"],
  );
  listener({bridgeState: {state: "connected", protocol: 3}});
  assert.equal(get("bridge-badge").textContent, "Connected");
  assert.equal(get("bridge-help").hidden, true);
  assert.equal(get("bridge-disconnect").hidden, false);
  await get("bridge-disconnect").onclick();
  assert.ok(messages.some(message => message.bridge === "disconnect"));
  assert.equal(get("bridge-disconnect").hidden, true);
  assert.equal(get("bridge-status").textContent, "Local clients disconnected.");
});

test("palette commands lead to client management and automatic approvals, and disconnect local clients", async () => {
  const opened = [];
  const messages = [];
  const browser = {
    runtime: {
      getURL: path => `moz-extension://test/${path}`,
      sendMessage: async message => {
        messages.push(message);
        return {ok: true};
      },
    },
    tabs: {
      create: async options => {
        opened.push(options.url);
      },
    },
  };
  const {sandbox} = page(["tab-actions.js", "tab-age.js"], browser);
  sandbox.window = {close: () => {}};
  const script = source("contexts.js");
  vm.runInContext(script.slice(0, script.indexOf("// ---------- Steps ----------")), sandbox);
  const run = id =>
    vm.runInContext(`commandEntries().find(entry => entry.id === ${JSON.stringify(id)}).run()`, sandbox);
  await run("local-clients");
  await run("auto-approve");
  await run("disconnect-local-clients");
  assert.deepEqual(opened, [
    "moz-extension://test/options.html#clients-heading",
    "moz-extension://test/options.html#action-heading",
  ]);
  assert.deepEqual(structuredClone(messages.at(-1)), {bridge: "disconnect"});
});
