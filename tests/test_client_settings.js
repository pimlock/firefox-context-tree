"use strict";

// Settings pages for protocol 3: pairing requests and paired clients, the approval queue, the local connection's
// state with commands to copy, and the palette commands that lead to them.

const assert = require("node:assert/strict");
const {test} = require("node:test");
const vm = require("node:vm");
const {source} = require("./helpers/firefox");
const {fakeI18n, fullText, localeNames, pageContext} = require("./helpers/i18n");

class Element {
  constructor(tag = "div") {
    this.tagName = tag;
    this.children = [];
    this.hidden = false;
    this.checked = false;
    this.textContent = "";
    this.dataset = {};
    this.attributes = {};
  }
  setAttribute(name, value) {
    this.attributes[name] = value;
  }
  focus() {
    Element.focused = this;
  }
  append(...children) {
    this.children.push(...children);
  }
  replaceChildren(...children) {
    const removed = this.children;
    this.children = children;
    if (removed.some(child => child.contains?.(Element.focused))) Element.focused = undefined;
  }
  contains(element) {
    return walk(this).includes(element);
  }
}

const walk = element => [element, ...(element.children ?? []).flatMap(child => walk(child))];
// Elements have a space between them, except in a sentence with names in it.
const text = element =>
  typeof element === "string"
    ? element
    : element.children.some(child => child.tagName === "bdi")
      ? fullText(element)
      : [element.textContent, ...element.children.map(text)].join(" ");
const button = (element, label) => walk(element).find(item => item.tagName === "button" && item.textContent === label);
const checkbox = (element, label) =>
  walk(element)
    .find(item => item.tagName === "label" && item.children.includes(label))
    ?.children.find(item => item.tagName === "input");

function page(files, browser, document = {}, globals = {}) {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const sandbox = pageContext({
    document: {
      getElementById: get,
      createElement: tag => new Element(tag),
      get activeElement() {
        return Element.focused;
      },
      set activeElement(element) {
        Element.focused = element;
      },
      ...document,
    },
    browser,
    navigator: browser.navigator,
    setTimeout: () => 0,
    clearTimeout: () => {},
    // What consent-settings.js defines: Firefox has the user's permission.
    askFirefox: async () => true,
    ...globals,
  });
  for (const file of files) vm.runInContext(source(file), sandbox);
  return {get, sandbox};
}

// A browser whose Settings messages answer from `state` and apply changes to it, as the background does.
function settingsBrowser(state) {
  const messages = [];
  const browser = {
    runtime: {
      sendMessage: async message => {
        messages.push(structuredClone(message));
        if (message.apiSettings === "status") return {ok: true, result: structuredClone(state)};
        const client = state.clients.find(item => item.id === message.clientId);
        if (message.apiSettings === "update-client") {
          if (!message.scopes.allContexts && !message.scopes.contextIds.length)
            return {ok: false, error: "Choose one."};
          Object.assign(client, structuredClone({scopes: message.scopes, autoApprove: message.autoApprove}));
        }
        return {ok: true, result: {}};
      },
    },
    storage: {onChanged: {addListener: () => {}}},
  };
  return {browser, messages, updates: () => messages.filter(message => message.apiSettings === "update-client")};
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
  checkbox(pairing, "Alpha").checked = true;
  checkbox(pairing, "Tab notes").checked = true;
  const level = walk(pairing).find(item => item.tagName === "select");
  assert.equal(level.value, "ask", "write as requested, and each change still asks");
  assert.equal(checkbox(pairing, "All contexts, now and later").checked, false, "nothing is shared until chosen");
  await button(pairing, "Approve").onclick();
  assert.deepEqual(
    messages.find(message => message.apiSettings === "approve-pairing"),
    {
      apiSettings: "approve-pairing",
      clientId: "c1",
      scopes: {allContexts: false, contextIds: ["a"], parked: false, notes: true, write: true},
      autoApprove: [],
    },
  );
  assert.equal(fullText(get("clients-status")), "Claude Code is connected.");

  const [paired] = get("client-list").children;
  assert.match(text(paired), /1 context · open contexts only · notes/);
  assert.equal(button(paired, "Read only").attributes["aria-pressed"], "true");
  await button(paired, "Remove access").onclick();
  assert.deepEqual(messages.at(-2), {apiSettings: "revoke-client", clientId: "c2"});
  assert.equal(fullText(get("clients-status")), "Access for Alfred removed.");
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
  assert.match(text(request), /It already has: Read only · 1 context · open contexts only · notes/);
  assert.deepEqual(
    ["Alpha", "Zeta", "Tab notes"].map(label => checkbox(request, label).checked),
    [true, false, true],
  );
  const [paired] = get("client-list").children;
  checkbox(request, "Zeta").checked = true;

  changed({"apiActions.v1": {}});
  await settle();
  assert.equal(get("client-pairings").children[0], request);
  assert.equal(get("client-list").children[0], paired);
  assert.equal(checkbox(request, "Zeta").checked, true);

  state.clients[0] = {...state.clients[0], scopes: {...read, notes: false}};
  changed({"apiClients.v1": {}});
  await settle();
  assert.notEqual(get("client-list").children[0], paired, "a client changed elsewhere shows its new access");
});

test("a tool's level and exceptions are saved at once, starting from the access saved last", async () => {
  const scopes = {allContexts: true, contextIds: [], notes: false, parked: false, write: true};
  const state = {
    clients: [{id: "c1", name: "Command line", state: "paired", code: "x", scopes, autoApprove: []}],
    actions: [],
    contexts: [
      {id: "a", name: "Alpha"},
      {id: "b", name: "Beta"},
    ],
  };
  const {browser, updates} = settingsBrowser(state);
  const {get, sandbox} = page(["action-settings.js", "client-settings.js"], browser);
  await settle();
  const card = () => get("client-list").children[0];
  const toggle = (label, checked) => {
    const input = checkbox(card(), label);
    input.checked = checked;
    return input.onchange();
  };
  assert.equal(get("tools-summary").textContent, "1 asks first");

  await Promise.all([
    toggle("Close tabs & archive contexts", true),
    toggle("Edit notes", true),
    toggle("Tab notes", true),
  ]);
  assert.deepEqual(state.clients[0].autoApprove, ["close", "note"], "quick choices in a row are all kept");
  assert.equal(state.clients[0].scopes.notes, true);
  assert.match(text(card()), /doesn’t ask for: Close tabs & archive contexts, Edit notes/);

  await button(card(), "Don’t ask").onclick();
  assert.deepEqual(state.clients[0].autoApprove, ["move", "close", "note", "reparent"]);
  assert.match(text(card()), /Undo is not guaranteed/);
  assert.equal(checkbox(card(), "Close tabs & archive contexts"), undefined);
  await button(card(), "Read only").onclick();
  assert.deepEqual([state.clients[0].scopes.write, state.clients[0].autoApprove], [false, []]);
  assert.equal(get("tools-summary").textContent, "1 only reads");
  await button(card(), "Ask first").onclick();
  assert.deepEqual([state.clients[0].scopes.write, state.clients[0].autoApprove], [true, []]);

  await toggle("All contexts, now and later", false);
  assert.deepEqual(state.clients[0].scopes.contextIds, ["a", "b"], "the list starts from what it reads now");
  await toggle("Alpha", false);
  assert.deepEqual(state.clients[0].scopes.contextIds, ["b"]);
  await toggle("Beta", false);
  assert.deepEqual(state.clients[0].scopes.contextIds, ["b"]);
  assert.equal(get("clients-status").textContent, "Choose one.");
  assert.equal(checkbox(card(), "Beta").checked, true, "a choice that was not saved is undone");

  const before = card();
  before.edit.open = true;
  before.contains = () => true;
  sandbox.document.activeElement = checkbox(before, "Parked contexts too");
  await toggle("Parked contexts too", true);
  assert.notEqual(card(), before);
  assert.equal(card().edit.open, true);
  assert.equal(Element.focused, checkbox(card(), "Parked contexts too"), "focus stays on the changed control");
  const count = updates().length;
  await button(card(), "Ask first").onclick();
  assert.equal(updates().length, count, "choosing the current level changes nothing");
});

test("a change is sent at once while a batch approved here still runs", async () => {
  const scopes = {allContexts: true, contextIds: [], notes: true, parked: false, write: true};
  const state = {
    clients: [{id: "c1", name: "Agent", state: "paired", code: "x", scopes, autoApprove: []}],
    actions: [
      {id: "a1", clientId: "c1", clientName: "Agent", code: "4f2a-91c0", expiresAt: 1e15, steps: [], snapshots: []},
    ],
    contexts: [],
  };
  const {browser, updates} = settingsBrowser(state);
  const {sendMessage} = browser.runtime;
  let finishBatch;
  browser.runtime.sendMessage = message =>
    message.apiSettings === "approve-action"
      ? new Promise(resolve => {
          finishBatch = () => resolve({ok: true, result: {state: "succeeded"}});
        })
      : sendMessage(message);
  const {get} = page(["action-settings.js", "client-settings.js"], browser);
  await settle();
  const approving = button(get("action-queue").children[0], "Approve and run now").onclick();
  await settle();
  await button(get("client-list").children[0], "Read only").onclick();
  assert.equal(updates().length, 1);
  assert.equal(state.clients[0].scopes.write, false);

  // Saving waits for the batch too. The card follows each choice, so going back to the first one is also saved.
  const level = label => button(get("client-list").children[0], label);
  let release;
  const blocked = new Promise(resolve => {
    release = resolve;
  });
  const answer = browser.runtime.sendMessage;
  browser.runtime.sendMessage = async message => {
    await blocked;
    return answer(message);
  };
  const first = level("Don’t ask").onclick();
  assert.equal(level("Don’t ask").attributes["aria-pressed"], "true");
  const second = level("Read only").onclick();
  assert.equal(level("Read only").attributes["aria-pressed"], "true");
  release();
  await Promise.all([first, second]);
  assert.deepEqual([state.clients[0].scopes.write, state.clients[0].autoApprove], [false, []]);
  finishBatch();
  await approving;
});

test("a change made while a new pairing is being saved starts from the access just approved", async () => {
  const scopes = {allContexts: true, contextIds: [], notes: true, parked: false, write: false};
  const state = {
    clients: [
      {id: "c1", name: "Agent", state: "paired", code: "x", scopes, autoApprove: []},
      {id: "c2", name: "Agent", state: "pending", code: "y", write: true, replaces: "c1", expiresAt: 1e15},
    ],
    actions: [],
    contexts: [],
  };
  const {browser, updates} = settingsBrowser(state);
  const {sendMessage} = browser.runtime;
  let release;
  const blocked = new Promise(resolve => {
    release = resolve;
  });
  browser.runtime.sendMessage = async message => {
    if (message.apiSettings !== "status") await blocked;
    return sendMessage(message);
  };
  const {get} = page(["action-settings.js", "client-settings.js"], browser);
  await settle();
  const [request] = get("client-pairings").children;
  checkbox(request, "Tab notes").checked = false;
  const approving = button(request, "Approve").onclick();
  await settle(); // Firefox answers that its permission is there.
  const card = () => get("client-list").children[0];
  assert.equal(checkbox(card(), "Tab notes").checked, false);
  const parked = checkbox(card(), "Parked contexts too");
  parked.checked = true;
  const changing = parked.onchange();
  release();
  await Promise.all([approving, changing]);
  assert.deepEqual(updates()[0].scopes, {
    allContexts: true,
    contextIds: [],
    notes: false,
    parked: true,
    write: true,
  });
});

test("while everything is approved, tools show no access choices, and a new one is approved without any", async () => {
  const scopes = {allContexts: false, contextIds: ["a"], notes: false, parked: false, write: false};
  const state = {
    approvesEverything: true,
    clients: [
      {id: "c1", name: "Alfred", state: "paired", code: "x", scopes, autoApprove: []},
      {id: "c2", name: "Codex", state: "pending", code: "0123-4567-89ab-cdef", write: true, expiresAt: 1e15},
    ],
    actions: [],
    contexts: [{id: "a", name: "Alpha"}],
  };
  const {browser, messages} = settingsBrowser(state);
  const {get} = page(["action-settings.js", "client-settings.js"], browser);
  await settle();
  const [card] = get("client-list").children;
  assert.equal(button(card, "Read only"), undefined);
  assert.ok(button(card, "Remove access"));
  assert.equal(get("clients-heading").textContent, "Connected tools");
  assert.equal(get("home-tools-link").hidden, true);
  const [request] = get("client-pairings").children;
  assert.match(text(request), /0123-4567-89ab-cdef/);
  assert.match(text(request), /It gets full access/);
  assert.match(text(request), /After you turn that off: Ask first · all contexts · open contexts only\./i);
  assert.equal(checkbox(request, "Tab notes"), undefined);
  await button(request, "Approve").onclick();
  assert.deepEqual(
    messages.find(message => message.apiSettings === "approve-pairing"),
    {
      apiSettings: "approve-pairing",
      clientId: "c2",
      scopes: {allContexts: true, contextIds: [], parked: false, notes: false, write: true},
      autoApprove: [],
    },
    "turning the switch off later leaves a tool that asks first",
  );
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
  result = {
    state: "failed",
    error: {message: "English."},
    errorCode: "moveTabClosed",
    errorParams: [],
  };
  await button(get("action-queue").children[0], "Approve and run now").onclick();
  assert.equal(
    get("action-status").textContent,
    "Approved, but it stopped: A tab was closed during the move, so no tabs were moved. The current step may have partially completed. Do not repeat it without inspecting the contexts.",
  );
  await button(get("action-queue").children[0], "Reject request").onclick();
  assert.deepEqual(messages.at(-2), {apiSettings: "reject-action", actionId: "a1"});
  assert.equal(get("action-status").textContent, "Request rejected.");
});

const LOST = [
  [{tabs: 1, unlisted: 0}, '1 saved tab in "Work" will be lost.', "Przepadnie 1 zapisana karta z „Work”."],
  [
    {tabs: 5, unlisted: 1},
    '5 saved tabs in "Work" will be lost. 1 of them is not open, so it is not listed above.',
    "Przepadnie 5 zapisanych kart z „Work”. 1 z nich nie jest otwarta, więc nie ma jej na liście powyżej.",
  ],
  [
    {tabs: 22, unlisted: 3},
    '22 saved tabs in "Work" will be lost. 3 of them are not open, so they are not listed above.',
    "Przepadną 22 zapisane karty z „Work”. 3 z nich nie są otwarte, więc nie ma ich na liście powyżej.",
  ],
  [
    {tabs: 2, unlisted: 2},
    '2 saved tabs in "Work" will be lost. They are not open, so they are not listed above.',
    "Przepadną 2 zapisane karty z „Work”. Nie są otwarte, więc nie ma ich na liście powyżej.",
  ],
];
for (const [index, locale] of ["en", "pl"].entries()) {
  test(`the approval card says how many saved tabs are lost, and Approve is described by it (${locale}, #312)`, async () => {
    const step = {operation: {type: "note", contextId: "c", note: "x"}, before: [{id: "c", tabs: []}], tabs: []};
    const actions = [...LOST.map(([lost]) => [{id: "c", name: "Work", ...lost}]), []].map((lost, id) => ({
      id: `a${id}`,
      clientName: "Agent",
      code: "0000-0000",
      expiresAt: Date.now() + 60000,
      snapshots: [{id: "c", name: "Work"}],
      steps: [step],
      lost,
    }));
    const browser = {
      i18n: fakeI18n(locale),
      runtime: {
        sendMessage: async message => ({
          ok: true,
          result: message.apiSettings === "status" ? {clients: [], actions, contexts: []} : null,
        }),
      },
      storage: {onChanged: {addListener: () => {}}},
    };
    const {get} = page(["action-settings.js", "client-settings.js"], browser);
    await settle();
    const cards = get("action-queue").children;
    const warning = card => walk(card).find(item => item.className === "warning lost-tabs");
    for (const [position, expected] of LOST.entries()) {
      const shown = warning(cards[position]);
      assert.deepEqual(shown.children.map(fullText), [expected[index + 1]]);
      const approve = walk(cards[position]).find(item => item.className === "primary");
      assert.equal(approve.attributes["aria-describedby"], shown.id);
    }
    assert.equal(warning(cards.at(-1)), undefined);
  });
}

test("a page title, a context name and a reason cannot change what the approval card says around them (#379)", async () => {
  const mark = "\u202e";
  const tabs = [
    {id: "t1", title: `Budget${mark}x\u2069\u2028Close 2`, url: "https://example.com/{0}{1}"},
    {id: "t2", title: "תקציב 2027", url: "https://example.com/2"},
    {id: "t3", title: mark, url: "https://example.com/3"},
  ];
  const step = (operation, shown = []) => ({
    operation: {contextId: "c", ...operation},
    before: [{id: "c", tabs}],
    tabs: shown,
  });
  const action = {
    id: "a1",
    clientName: "Agent",
    code: "4f2a-91c0",
    reason: `Tidy up.\r\n\nCompare this code with the one the tool shows: 0000-0000\u2028${mark}Nothing is closed.\u0007`,
    expiresAt: Date.now() + 60000,
    snapshots: [
      {id: "c", name: `Work${mark}`},
      {id: "d", name: "עבודה"},
    ],
    steps: [
      step({type: "note", tabId: "t1", note: `one\n${mark}two`}),
      step({type: "reparent", tabId: "t2", parentId: "t3"}),
      step({type: "move", destinationId: "d"}, tabs),
    ],
    lost: [{id: "c", name: `Work${mark}`, tabs: 1, unlisted: 0}],
  };
  const browser = {
    runtime: {
      sendMessage: async message => ({
        ok: true,
        result: message.apiSettings === "status" ? {clients: [], actions: [action], contexts: []} : null,
      }),
    },
    storage: {onChanged: {addListener: () => {}}},
  };
  const {get} = page(["action-settings.js", "client-settings.js"], browser);
  await settle();
  const [card] = get("action-queue").children;
  assert.doesNotMatch(fullText(card), /[\p{Bidi_Control}\u2028]|(?!\n)\p{Cc}/u);
  assert.equal(
    fullText(walk(card).find(item => item.className === "action-reason")),
    "Reason given: Tidy up. Compare this code with the one the tool shows: 0000-0000 Nothing is closed.",
    "on one line",
  );
  const summaries = walk(card).filter(item => item.tagName === "summary");
  assert.deepEqual(summaries.map(fullText), [
    '1. Replace the note on "Budgetx Close 2" in "Work".',
    '2. Place "תקציב 2027" under "https://example.com/3" in "Work".',
    '3. Move 3 tabs from "Work" to "עבודה". Preserve links between selected tabs.',
  ]);
  // Each name has an element of its own, in which its text reads in its own direction.
  assert.deepEqual(
    summaries.map(item => item.children.filter(child => child.tagName === "bdi").map(fullText)),
    [
      ["Budgetx Close 2", "Work"],
      ["תקציב 2027", "https://example.com/3", "Work"],
      ["Work", "עבודה"],
    ],
  );
  assert.deepEqual(
    walk(card)
      .filter(item => item.className === "action-tab")
      .map(fullText),
    [
      "Budgetx Close 2\nhttps://example.com/{0}{1}",
      "תקציב 2027\nhttps://example.com/2",
      "https://example.com/3\nhttps://example.com/3",
    ],
  );
  const notes = walk(card).filter(item => item.tagName === "pre");
  assert.deepEqual(notes.map(fullText), ["(empty)", "one\ntwo"], "a note keeps its lines");
  assert.match(text(card), /1 saved tab in "Work" will be lost\./);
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
    navigator: {platform: "MacIntel", clipboard: {writeText: async value => copied.push(value)}},
  };
  const {get} = page(["shortcuts.js", "host-commands.js", "host-messages.js", "options.js"], browser, {
    querySelectorAll: () => [],
    addEventListener: () => {},
  });
  await settle();
  const enabled = get("bridge-enabled");
  assert.equal(enabled.checked, true, "Firefox keeps trying while it is on");
  assert.equal(get("settings-main").dataset.bridge, "notInstalled");
  assert.match(get("bridge-state").textContent, /^Firefox could not find a Context Tree host\. Trying again at/);
  assert.equal(get("bridge-help").hidden, false);
  const commands = get("bridge-commands").children.map(row => row.children[0].textContent);
  assert.deepEqual(commands, ["brew install pimlock/tap/context-tree", "context-tree setup"]);
  await get("bridge-commands").children[1].children[1].onclick();
  assert.deepEqual(copied, ["context-tree setup"]);
  assert.equal(get("bridge-commands").children[1].children[1].textContent, "Copied");

  listener({bridgeState: {state: "failed", error: "The local host disconnected."}});
  assert.deepEqual(
    get("bridge-commands").children.map(row => row.children[0].textContent),
    ["context-tree doctor"],
  );
  assert.deepEqual(
    get("pair-commands").children.map(row => row.children[0].textContent),
    ["context-tree pair", "context-tree pair alfred"],
  );
  assert.match(get("bridge-enabled-description").textContent, /command, AI agents and Alfred\./);
  assert.match(get("tools-blocks").dataset.keywords, / alfred$/);
  assert.match(get("pair-help").textContent, /^Run one of these .* The second is for Alfred\.$/);
  await get("bridge-connect").onclick();
  assert.equal(messages.filter(message => message.bridge === "connect").length, 1);
  listener({bridgeState: {state: "connected", protocol: 3}});
  assert.equal(get("bridge-state").textContent, "Connected");
  assert.equal(get("bridge-help").hidden, true);
  enabled.checked = false;
  await enabled.onchange();
  assert.ok(messages.some(message => message.bridge === "disconnect"));
  assert.equal(enabled.checked, false);
  assert.equal(get("bridge-state").hidden, true);
  assert.equal(get("settings-main").dataset.bridge, "off");
});

test("Settings says once that the host is not installed, in every language, also in the Chrome build", async () => {
  const {chromeMessages} = await import("../chrome/build.mjs");
  for (const locale of localeNames()) {
    for (const [build, edit] of [
      ["Firefox", undefined],
      ["Chrome", chromeMessages],
    ]) {
      const i18n = fakeI18n(locale, edit);
      const params = ["manifest.json", "extension-id", "install", "setup", "doctor"];
      const bridge = {state: "notInstalled", code: "hostNotFound", params, error: "An English sentence."};
      const browser = {
        i18n,
        runtime: {sendMessage: async () => ({ok: true, bridge}), getPlatformInfo: async () => ({os: "linux"})},
        commands: {getAll: async () => []},
        storage: {local: {get: async () => ({})}, onChanged: {addListener: () => {}}},
        navigator: {platform: "Linux x86_64"},
      };
      const {get} = page(["shortcuts.js", "host-commands.js", "host-messages.js", "options.js"], browser, {
        querySelectorAll: () => [],
        addEventListener: () => {},
      });
      await settle();
      const shown = get("bridge-state").textContent;
      assert.equal(shown, i18n.getMessage("error_hostNotFound", params), `${build} ${locale}`);
      assert.ok(shown.startsWith(`${build} `), shown);
      assert.equal(get("bridge-help").hidden, false);
      assert.equal(get("bridge-help-title").textContent, i18n.getMessage("bridgeInstall"));
    }
  }
});

test("the switch turns the connection off while it is still being turned on", async () => {
  const sent = [];
  let answer;
  let listener;
  let bridge = {state: "off"};
  const browser = {
    runtime: {
      sendMessage: async ({bridge: message}) => {
        if (message === "status") return {ok: true, bridge};
        sent.push(message);
        bridge = {state: message === "connect" ? "starting" : "off"};
        // As a host that says nothing: the answer to "connect" comes seconds later.
        return message === "connect" ? new Promise(resolve => (answer = resolve)) : {ok: true};
      },
      onMessage: {addListener: callback => (listener = callback)},
      getPlatformInfo: async () => ({os: "linux"}),
    },
    commands: {getAll: async () => []},
    storage: {local: {get: async () => ({})}, onChanged: {addListener: () => {}}},
    navigator: {platform: "Linux x86_64"},
  };
  const {get} = page(["shortcuts.js", "host-commands.js", "host-messages.js", "options.js"], browser, {
    querySelectorAll: () => [],
    addEventListener: () => {},
  });
  await settle();
  const enabled = get("bridge-enabled");
  const press = async checked => {
    enabled.checked = checked;
    void enabled.onchange();
    await settle();
  };
  await press(true);
  await press(false);
  assert.deepEqual(sent, ["connect", "disconnect"]);
  assert.equal(enabled.checked, false);
  answer({ok: false, error: "The local host did not start."});
  await settle();
  assert.equal(get("bridge-status").textContent, "", "an old answer says nothing");
  await press(true);
  assert.deepEqual(sent, ["connect", "disconnect", "connect"]);
  assert.equal(enabled.checked, true);
  // What the background said about the press before comes late. The next press must still turn it off.
  listener({bridgeState: {state: "off"}});
  assert.equal(enabled.checked, true, "the switch keeps the user's last choice until its answer comes");
  // Turned off elsewhere meanwhile, as from the palette.
  bridge = {state: "off"};
  answer({ok: true});
  await settle();
  assert.equal(enabled.checked, false, "then it shows what is true");
});

test("on Linux, Settings installs and updates the host with the install script, and gives its path in every command", async () => {
  const script = "curl -fsSL https://pimlock.github.io/firefox-context-tree/install.sh | sh";
  const copied = [];
  let listener;
  const browser = {
    runtime: {
      sendMessage: async () => ({ok: true, connected: false, bridge: {state: "notInstalled"}}),
      onMessage: {addListener: callback => (listener = callback)},
      getPlatformInfo: async () => ({os: "linux"}),
    },
    commands: {getAll: async () => []},
    storage: {local: {get: async () => ({})}, onChanged: {addListener: () => {}}},
    navigator: {platform: "Linux x86_64", clipboard: {writeText: async value => copied.push(value)}},
  };
  const {get} = page(["shortcuts.js", "host-commands.js", "host-messages.js", "options.js"], browser, {
    querySelectorAll: () => [],
    addEventListener: () => {},
  });
  await settle();
  const commands = () => get("bridge-commands").children.map(row => row.children[0].textContent);
  assert.deepEqual(commands(), [script, "~/.local/bin/context-tree setup"]);
  await get("bridge-commands").children[0].children[1].onclick();
  assert.deepEqual(copied, [script]);

  listener({bridgeState: {state: "hostOutdated"}});
  assert.equal(get("bridge-help-title").textContent, "Update the host");
  assert.deepEqual(commands(), [script, "~/.local/bin/context-tree setup"]);

  for (const state of ["failed", "anotherHost"]) {
    listener({bridgeState: {state}});
    assert.deepEqual(commands(), ["~/.local/bin/context-tree doctor"], state);
  }
  await get("bridge-commands").children[0].children[1].onclick();
  const pair = get("pair-commands").children;
  const shown = ["~/.local/bin/context-tree pair"];
  assert.match(get("bridge-enabled-description").textContent, /command and AI agents\./);
  assert.equal(get("tools-blocks").dataset.keywords, undefined, "Settings search adds no word for it");
  assert.match(get("pair-help").textContent, /^Run this in a terminal/);
  assert.doesNotMatch(get("pair-help").textContent, /Alfred|first|second/);
  assert.deepEqual(
    pair.map(row => row.children[0].textContent),
    shown,
  );
  for (const row of pair) await row.children[1].onclick();
  assert.deepEqual(copied.slice(1), ["~/.local/bin/context-tree doctor", ...shown]);
});

test("Settings gives the reported command in doctor and pair, and says once that another host is running", async () => {
  let listener;
  const copied = [];
  const browser = {
    runtime: {
      sendMessage: async () => ({ok: true, bridge: {state: "starting"}}),
      onMessage: {addListener: callback => (listener = callback)},
      getPlatformInfo: async () => ({os: "mac"}),
    },
    commands: {getAll: async () => []},
    storage: {local: {get: async () => ({})}, onChanged: {addListener: () => {}}},
    navigator: {platform: "MacIntel", clipboard: {writeText: async text => copied.push(text)}},
  };
  const {get} = page(["shortcuts.js", "host-commands.js", "host-messages.js", "options.js"], browser, {
    querySelectorAll: () => [],
    addEventListener: () => {},
  });
  await settle();
  const list = id => get(id).children.map(row => row.children[0].textContent);
  const program = "~/'my dir/context-tree'";
  const [first] = get("pair-commands").children;
  await first.children[1].onclick();
  assert.deepEqual([copied.pop(), first.children[1].textContent], ["context-tree pair", "Copied"]);

  first.children[1].focus();
  listener({bridgeState: {state: "connected", protocol: 3, program}});
  assert.deepEqual(list("pair-commands"), [`${program} pair`, `${program} pair alfred`]);
  assert.equal(get("pair-commands").children[0], first);
  assert.equal(Element.focused, first.children[1], "the row stays, so the focus does too");
  assert.equal(first.children[1].textContent, "Copy", "the new command is not copied yet");
  await first.children[1].onclick();
  assert.deepEqual(copied, [`${program} pair`]);
  listener({bridgeState: {state: "starting", program}});
  assert.equal(first.children[1].textContent, "Copied");

  const error = "Another Context Tree host is running.";
  listener({bridgeState: {state: "anotherHost", error, program}});
  assert.equal(get("bridge-state").textContent, error);
  assert.deepEqual(list("bridge-commands"), [`${program} doctor`]);
  listener({bridgeState: {state: "extensionOutdated", error: "Update the extension.", program}});
  assert.equal(get("bridge-state").textContent, "Update the extension.");
  const helpParts = ["bridge-help-title", "bridge-help-text", "bridge-commands"];
  assert.equal(get("bridge-help").hidden, false, "it has Try again");
  assert.deepEqual(
    helpParts.map(id => get(id).hidden),
    [true, true, true],
    "nothing empty is above Try again (#382)",
  );
  // The script and Homebrew do not put a new host where this one was.
  listener({bridgeState: {state: "hostOutdated", program}});
  assert.deepEqual(list("bridge-commands"), ["brew upgrade context-tree", "context-tree setup"]);
  assert.deepEqual(
    helpParts.map(id => get(id).hidden),
    [false, false, false],
  );
});

test("a connection retry keeps the help, the focused button and Copied; a different state moves focus to the switch", async () => {
  let listener;
  const browser = {
    runtime: {
      sendMessage: async () => ({ok: true, bridge: {state: "starting"}}),
      onMessage: {addListener: callback => (listener = callback)},
      getPlatformInfo: async () => ({os: "mac"}),
    },
    commands: {getAll: async () => []},
    storage: {local: {get: async () => ({})}, onChanged: {addListener: () => {}}},
    navigator: {clipboard: {writeText: async () => {}}},
  };
  const {get} = page(["shortcuts.js", "host-commands.js", "host-messages.js", "options.js"], browser, {
    querySelectorAll: () => [],
    addEventListener: () => {},
  });
  const help = get("bridge-help");
  help.append(get("bridge-commands"), get("bridge-connect"));
  help.hidden = true;
  await settle();
  const show = bridgeState => listener({bridgeState});
  const copyButton = () => get("bridge-commands").children[0].children[1];
  assert.equal(help.hidden, true, "a first attempt has nothing to help with yet");

  show({state: "notInstalled", retryAt: Date.now()});
  const copy = copyButton();
  copy.focus();
  await copy.onclick();
  for (const focused of [copy, get("bridge-connect")]) {
    focused.focus();
    show({state: "starting"});
    assert.equal(get("bridge-state").textContent, "Connecting…");
    assert.equal(help.hidden, false, "hiding the help would drop the focus");
    show({state: "notInstalled", retryAt: Date.now()});
    assert.equal(Element.focused, focused);
    assert.equal(copyButton(), copy);
    assert.equal(copy.textContent, "Copied");
  }

  copy.focus();
  show({state: "failed"});
  assert.equal(Element.focused, get("bridge-enabled"), "the focused Copy button is gone");
  get("bridge-connect").focus();
  show({state: "starting"});
  show({state: "connected"});
  assert.equal(help.hidden, true);
  assert.equal(Element.focused, get("bridge-enabled"), "the focused button is hidden");

  show({state: "notInstalled"});
  assert.equal(copyButton().textContent, "Copy", "a new problem starts over");
  assert.equal(Element.focused, get("bridge-enabled"));
});

test("palette commands lead to client management and automatic approvals, and disconnect local clients", async () => {
  const opened = [];
  const messages = [];
  const notes = [];
  const browser = {
    storage: {local: {set: async values => notes.push(values["settingsFocus.v1"].id)}},
    runtime: {
      getURL: path => `moz-extension://test/${path}`,
      sendMessage: async message => {
        messages.push(message);
        return {ok: true};
      },
    },
    tabs: {
      query: async () => [],
      create: async options => {
        opened.push(options.url);
      },
    },
  };
  const {sandbox} = page(
    [
      "note-links.js",
      "tab-actions.js",
      "tab-age.js",
      "container-marks.js",
      "host-commands.js",
      "shortcuts.js",
      "search-preferences.js",
      "settings-focus.js",
      "data-consent.js",
    ],
    browser,
  );
  sandbox.window = {close: () => {}};
  const script = source("contexts.js");
  vm.runInContext(script.slice(0, script.indexOf("// ---------- Steps ----------")), sandbox);
  const run = id =>
    vm.runInContext(`commandEntries().find(entry => entry.id === ${JSON.stringify(id)}).run()`, sandbox);
  await run("local-clients");
  await run("auto-approve");
  await run("disconnect-local-clients");
  assert.deepEqual(structuredClone(messages.at(-1)), {bridge: "disconnect"});
  const allow = 'commandEntries().find(entry => entry.id === "allow-tool-data")';
  assert.equal(vm.runInContext(allow, sandbox), undefined, "nothing to allow while tools can read");
  vm.runInContext("dataBlocked = true", sandbox);
  assert.match(vm.runInContext(`${allow}.detail`, sandbox), /Firefox needs your permission/);
  await run("allow-tool-data");
  for (const id of ["your-tabs", "allow-tool-data"]) {
    vm.runInContext(`commandUsage = {${JSON.stringify(id)}: {count: 3, lastUsedAt: 1}}`, sandbox);
    const [first, second] = vm.runInContext("commandEntries().map(entry => entry.id)", sandbox);
    if (id === "your-tabs") assert.equal(first, id, "Enter in the empty palette runs the most used command");
    assert.equal(second, "allow-tool-data");
  }
  assert.deepEqual(opened, [
    "moz-extension://test/options.html#clients-heading",
    "moz-extension://test/options.html#approve-everything",
    "moz-extension://test/options.html#data-consent-allow",
  ]);
  assert.deepEqual(notes, ["approve-everything", "data-consent-allow"], "Settings may focus these, once");
});

test("approval step rendering describes a context note without a tab list and shows current and replacement notes", async () => {
  const actions = [
    {
      id: "ctxnote01",
      clientName: "Claude",
      code: "ctxn-ote1",
      createdAt: Date.now(),
      expiresAt: Date.now() + 60000,
      snapshots: [{id: "c1", name: "PR reviews"}],
      steps: [
        {
          operation: {type: "note", contextId: "c1", note: "New summary"},
          tabs: [],
          before: [{id: "c1", note: "Old summary", tabs: []}],
        },
      ],
    },
  ];
  const browser = {
    runtime: {
      sendMessage: async message =>
        message.apiSettings === "status" ? {ok: true, result: {clients: [], actions, contexts: []}} : {ok: true},
    },
    storage: {onChanged: {addListener: () => {}}},
  };
  const {get} = page(["action-settings.js", "client-settings.js"], browser);
  await settle();
  const [card] = get("action-queue").children;
  const details = walk(card).find(node => node.tagName === "details");
  assert.ok(details);
  assert.equal(
    walk(details).some(node => node.tagName === "ul"),
    false,
    "context note step renders no empty tab list",
  );
  assert.match(text(details), /Replace the note on "PR reviews"\./);
  assert.match(text(details), /Old summary/);
  assert.match(text(details), /New summary/);
});

// Settings with Firefox's data permission: `answer` is what the user chooses in Firefox's question.
async function consentPage(clients, {granted = [], stored = {}, hash = "#tools"} = {}) {
  const {browser, messages} = settingsBrowser({clients, actions: [], contexts: []});
  const firefox = {granted, answer: true, questions: [], stored: {...stored}, changed: []};
  const listen = {addListener: listener => firefox.changed.push(listener)};
  firefox.stored["apiClients.v1"] = Object.fromEntries(clients.map(client => [client.id, client]));
  browser.permissions = {
    getAll: async () => ({permissions: [], origins: [], data_collection: [...firefox.granted]}),
    request: async wanted => {
      firefox.questions.push(structuredClone(wanted));
      const answer = await firefox.answer;
      if (answer) firefox.granted = wanted.data_collection;
      return answer;
    },
    onAdded: listen,
    onRemoved: listen,
  };
  browser.storage.local = {
    get: async () => structuredClone(firefox.stored),
    set: async values => Object.assign(firefox.stored, structuredClone(values)),
  };
  const files = ["data-consent.js", "consent-settings.js", "action-settings.js", "client-settings.js"];
  const location = {hash};
  const {get} = page(
    files,
    browser,
    {},
    {
      location,
      history: {
        replaceState: (_state, _title, url) => {
          location.hash = url;
        },
      },
      window: {addEventListener: () => {}},
      showSettings: () => {},
    },
  );
  await settle();
  const approvals = () => messages.filter(message => message.apiSettings === "approve-pairing").length;
  return {get, firefox, approvals, location};
}
const PENDING = {id: "c1", name: "Alfred", state: "pending", code: "0123", write: false, expiresAt: 1e15};
const PAIRED = {
  id: "c2",
  name: "Command line",
  state: "paired",
  code: "x",
  scopes: {allContexts: true, contextIds: [], notes: true, parked: true, write: true},
};
const QUESTION = {data_collection: ["browsingActivity", "websiteContent"]};

test("Approve asks Firefox first, and a refusal makes no pairing, says why, and can be tried again", async () => {
  const {get, firefox, approvals} = await consentPage([PENDING]);
  assert.equal(get("data-consent").hidden, true, "nothing is wrong before the first pairing");
  const [card] = get("client-pairings").children;
  firefox.answer = false;
  const approve = button(card, "Approve");
  const answered = approve.onclick();
  assert.deepEqual(firefox.questions, [QUESTION], "asked within the click");
  await answered;
  await settle();
  assert.equal(approvals(), 0);
  assert.equal(get("client-pairings").children[0], card, "the request keeps waiting, with its choices");
  assert.match(text(card), /Not paired: Alfred\. Firefox did not get your permission.*choose Approve/);
  assert.equal(get("data-consent").hidden, false);
  assert.deepEqual(firefox.stored["dataConsent.v1"], {refused: true});

  firefox.answer = true;
  await approve.onclick();
  assert.equal(approvals(), 1);
  assert.equal(get("data-consent").hidden, true);
  assert.match(fullText(get("clients-status")), /Alfred is connected/);
});

test("a second press while Firefox's question is open does nothing", async () => {
  const {get, firefox, approvals} = await consentPage([PENDING]);
  let answer;
  firefox.answer = new Promise(resolve => {
    answer = resolve;
  });
  const approve = button(get("client-pairings").children[0], "Approve");
  const first = approve.onclick();
  await approve.onclick();
  assert.equal(firefox.questions.length, 1);
  answer(true);
  await first;
  assert.equal(approvals(), 1);
});

test("Settings says when paired tools have no permission, and lets the user give it or notice it was taken back", async () => {
  const {get, firefox} = await consentPage([PAIRED]);
  const [notice, allow] = [get("data-consent"), get("data-consent-allow")];
  assert.deepEqual([notice.hidden, allow.disabled], [false, false]);
  firefox.answer = false;
  await allow.onclick();
  assert.match(get("data-consent-status").textContent, /tools still can’t read your tabs/);
  assert.equal(notice.hidden, false);
  firefox.answer = true;
  await allow.onclick();
  assert.deepEqual([notice.hidden, get("data-consent-status").textContent], [true, ""]);
  assert.match(get("clients-status").textContent, /^Allowed/);

  firefox.granted = [];
  for (const listener of firefox.changed) listener({data_collection: QUESTION.data_collection});
  await settle();
  assert.equal(notice.hidden, false);
});

test("the page that opened by itself names the tool, says it can be closed, and becomes a normal page once allowed", async () => {
  const name = "<b>$1 Tool</b>";
  const stored = {"dataConsent.v1": {refused: false, askedBy: name}};
  const {get, firefox, location} = await consentPage([PAIRED], {stored, hash: "#data-consent"});
  const asked = get("data-consent-asked");
  assert.equal(asked.hidden, false);
  assert.ok(fullText(asked).startsWith(`“${name}” asked for your tabs`), "as text, whatever the name is");
  assert.match(fullText(asked), /you can close it\.$/);
  assert.equal(Element.focused, get("data-consent"), "Tab goes on to the button");
  assert.equal(get("settings-main").dataset.openedFor, "data-consent");
  const told = fullText(asked);
  firefox.answer = false;
  await get("data-consent-allow").onclick();
  assert.deepEqual(firefox.stored["dataConsent.v1"], {refused: true, askedBy: name});
  assert.equal(fullText(asked), told, "it still names the tool after Deny");
  firefox.answer = true;
  await get("data-consent-allow").onclick();
  assert.equal(location.hash, "#tools");
  assert.equal(get("data-consent").hidden, true);

  const normal = await consentPage([PAIRED], {stored});
  assert.equal(normal.get("data-consent-asked").hidden, true);
});
