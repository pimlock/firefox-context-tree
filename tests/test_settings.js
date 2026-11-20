"use strict";

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const vm = require("node:vm");

class Element {
  constructor(tag = "div") {
    this.tagName = tag;
    this.children = [];
    this.hidden = false;
    this.checked = false;
  }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  querySelectorAll(selector) {
    return this.children.filter(child => child instanceof Element).flatMap(child => [
      ...(child.tagName === "input" && (selector !== "input:checked" || child.checked) ? [child] : []),
      ...child.querySelectorAll(selector),
    ]);
  }
}

test("review settings hide the checklist, preserve choices, and submit the chosen scope", async () => {
  const elements = new Map();
  const document = {
    getElementById: id => {
      if (!elements.has(id)) elements.set(id, new Element());
      return elements.get(id);
    },
    createElement: tag => new Element(tag),
  };
  const calls = [];
  let grant = {contextIds: ["one"], allContexts: false, includeTags: false};
  const browser = {
    runtime: {sendMessage: async message => {
      calls.push(structuredClone(message));
      if (message.reviewSettings === "update") grant = {...message};
      return {ok: true, result: {pending: null, grant, contexts: [{id: "one", name: "One"}, {id: "two", name: "Two"}]}};
    }},
    storage: {onChanged: {addListener: () => {}}},
  };
  const sandbox = vm.createContext({document, browser, setTimeout: () => 0, clearTimeout: () => {}});
  vm.runInContext(readFileSync(join(__dirname, "..", "extension", "review-settings.js"), "utf8"), sandbox);
  await vm.runInContext("renderReviewAccess()", sandbox);
  const get = document.getElementById;
  const checklist = () => get("review-contexts").querySelectorAll("input");
  assert.deepEqual(checklist().map(c => c.checked), [true, false]);
  get("review-all-contexts").checked = true;
  get("review-all-contexts").onchange();
  assert.equal(get("review-context-selection").hidden, true);
  get("review-all-contexts").checked = false;
  get("review-all-contexts").onchange();
  assert.equal(get("review-context-selection").hidden, false);
  assert.deepEqual(checklist().map(c => c.checked), [true, false]);
  get("review-select-all").onclick();
  assert.deepEqual(checklist().map(c => c.checked), [true, true]);
  get("review-deselect-all").onclick();
  assert.deepEqual(checklist().map(c => c.checked), [false, false]);
  get("review-all-contexts").checked = true;
  get("review-all-contexts").onchange();
  get("review-form").onsubmit({preventDefault() {}});
  await new Promise(resolve => setImmediate(resolve));
  const submitted = calls.find(c => c.reviewSettings === "update");
  assert.equal(submitted.allContexts, true);
  assert.deepEqual(submitted.contextIds, []);
  assert.equal(get("review-context-selection").hidden, true);
});

test("Approve action in the palette opens the approval panel without granting approval", async () => {
  const elements = new Map();
  const document = {getElementById: id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  }};
  const messages = [];
  const opened = [];
  let closed = false;
  const browser = {
    runtime: {
      getURL: path => `moz-extension://test/${path}`,
      sendMessage: async message => { messages.push(message); return {ok: true}; },
    },
    tabs: {create: async options => { opened.push(options.url); }},
  };
  const sandbox = vm.createContext({document, browser, window: {close: () => { closed = true; }}});
  const source = readFileSync(join(__dirname, "..", "extension", "contexts.js"), "utf8");
  vm.runInContext(source.slice(0, source.indexOf("async function setMode")), sandbox);
  const entry = vm.runInContext("commandEntries().find(entry => entry.label === 'Approve action')", sandbox);
  await entry.run();
  assert.deepEqual(opened, ["moz-extension://test/options.html#action-heading"]);
  assert.equal(closed, true);
  assert.equal(messages.some(message => message.actionSettings === "approve"), false);
});

test("approval panel removes approved requests without losing their execution state", async () => {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const record = {
    id: "request", state: "pending", expiresAt: Date.now() + 60000,
    code: "comparison", completed: 0, snapshots: [{id: "context", name: "Context", tabs: []}],
    steps: [{operation: {type: "note", contextId: "context", tabId: "tab", note: "new"},
      before: [{id: "context", tabs: [{id: "tab", title: "Tab", note: "old"}]}],
      tabs: [{id: "tab", title: "Tab", url: "https://example.com"}]}],
  };
  const browser = {
    runtime: {sendMessage: async message => {
      if (message.actionSettings === "approve") record.state = "approved";
      return {ok: true, result: message.actionSettings === "status" ? record : {}};
    }},
    storage: {onChanged: {addListener: () => {}}},
  };
  const sandbox = vm.createContext({document: {getElementById: get, createElement: tag => new Element(tag)},
    browser, setTimeout: () => 0, clearTimeout: () => {}});
  vm.runInContext(readFileSync(join(__dirname, "..", "extension", "action-settings.js"), "utf8"), sandbox);
  await vm.runInContext("renderActionSettings()", sandbox);
  assert.equal(get("action-details").hidden, false);
  assert.equal(get("action-approve").hidden, false);
  await get("action-approve").onclick();
  assert.equal(record.state, "approved");
  assert.equal(record.steps.length, 1);
  assert.equal(get("action-details").hidden, true);
  assert.equal(get("action-details").children.length, 0);
  assert.equal(get("action-approve").hidden, true);
  assert.equal(get("action-reject").hidden, true);
  assert.equal(get("action-status").textContent, "Action approved.");
  for (const state of ["running", "succeeded", "failed", "interrupted", "rejected"]) {
    record.state = state;
    await vm.runInContext("renderActionSettings()", sandbox);
    assert.equal(get("action-details").hidden, true);
  }
  record.state = "pending";
  record.expiresAt = Date.now() - 1;
  await vm.runInContext("renderActionSettings()", sandbox);
  assert.equal(get("action-details").hidden, true);
  assert.equal(get("action-state").textContent, "No actions awaiting approval.");
});
