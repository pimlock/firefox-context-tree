"use strict";

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const vm = require("node:vm");
const {pageContext} = require("./helpers/i18n");

class Element {
  constructor(tag = "div") {
    this.tagName = tag;
    this.children = [];
    this.hidden = false;
    this.checked = false;
  }
  append(...children) {
    this.children.push(...children);
  }
  replaceChildren(...children) {
    this.children = children;
  }
  querySelectorAll(selector) {
    return this.children
      .filter(child => child instanceof Element)
      .flatMap(child => [
        ...(child.tagName === "input" && (selector !== "input:checked" || child.checked) ? [child] : []),
        ...child.querySelectorAll(selector),
      ]);
  }
}

test("Settings has a row for every shortcut in the manifest", () => {
  const read = file => readFileSync(join(__dirname, "..", "extension", file), "utf8");
  const rows = [...read("options.html").matchAll(/data-command="([^"]+)"/g)].map(([, command]) => command);
  assert.deepEqual(rows, Object.keys(JSON.parse(read("manifest.json")).commands));
});

test("shortcut settings show current bindings and delegate editing to Firefox", async () => {
  const outputs = Array.from({length: 4}, () => new Element("output"));
  const rows = ["_execute_browser_action", "open-command-palette", "search-tabs", "_execute_sidebar_action"].map(
    (command, index) => ({
      dataset: {command},
      querySelector: selector => (selector === "output" ? outputs[index] : null),
    }),
  );
  const edit = new Element("button");
  const status = new Element("p");
  const follow = new Element("input");
  const preferences = {};
  let onVisibilityChange;
  let opened = false;
  let shortcut = "Ctrl+Shift+Period";
  let searchTabs = "";
  let toggleSidebar = "";
  const document = {
    hidden: false,
    querySelectorAll: () => rows,
    getElementById: id => (id === "edit" ? edit : id === "follow-moved-tabs" ? follow : status),
    addEventListener: (event, callback) => {
      if (event === "visibilitychange") onVisibilityChange = callback;
    },
  };
  const browser = {
    storage: {
      local: {get: async () => preferences, set: async values => Object.assign(preferences, values)},
      onChanged: {addListener() {}},
    },
    commands: {
      getAll: async () => [
        {name: "_execute_browser_action", shortcut},
        {name: "open-command-palette", shortcut: "Ctrl+Shift+P"},
        {name: "search-tabs", shortcut: searchTabs},
        {name: "_execute_sidebar_action", shortcut: toggleSidebar},
      ],
      openShortcutSettings: async () => {
        opened = true;
      },
    },
    runtime: {getPlatformInfo: async () => ({os: "mac"})},
  };
  const sandbox = pageContext({document, browser});
  for (const file of ["shortcuts.js", "options.js"]) {
    vm.runInContext(readFileSync(join(__dirname, "..", "extension", file), "utf8"), sandbox);
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(outputs[0].textContent, "Command+Shift+.");
  assert.equal(outputs[1].textContent, "Command+Shift+P");
  assert.equal(outputs[2].textContent, "Not assigned");
  assert.equal(outputs[3].textContent, "Not assigned");
  assert.equal(follow.checked, false);
  follow.checked = true;
  await follow.onchange();
  assert.equal(preferences["followMovedTabs.v1"], true);
  await edit.onclick();
  assert.equal(opened, true);
  shortcut = "";
  searchTabs = "MacCtrl+Alt+K";
  toggleSidebar = "Ctrl+E";
  onVisibilityChange();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(outputs[0].textContent, "Not assigned");
  assert.equal(outputs[2].textContent, "Control+Alt+K");
  assert.equal(outputs[3].textContent, "Command+E");
  assert.equal(status.textContent, "");
});

test("Settings shows tab ages in the sidebar by default and saves the choice", async () => {
  const read = file => readFileSync(join(__dirname, "..", "extension", file), "utf8");
  const html = read("options.html");
  assert.match(html, /<input id="show-tab-age" type="checkbox"/);
  const scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map(([, src]) => src);
  assert.ok(scripts.indexOf("tab-age.js") < scripts.indexOf("sidebar-settings.js"));

  const elements = new Map();
  const document = {
    getElementById: id => {
      if (!elements.has(id)) elements.set(id, new Element("input"));
      return elements.get(id);
    },
    querySelectorAll: () => [],
  };
  const preferences = {};
  let onChanged;
  const browser = {
    storage: {
      local: {get: async () => ({...preferences}), set: async values => Object.assign(preferences, values)},
      onChanged: {
        addListener: listener => {
          onChanged = listener;
        },
      },
    },
  };
  const sandbox = pageContext({document, browser});
  for (const file of ["tab-age.js", "appearance-preferences.js", "sidebar-settings.js"]) {
    vm.runInContext(read(file), sandbox);
  }
  await new Promise(resolve => setImmediate(resolve));
  const checkbox = elements.get("show-tab-age");
  assert.equal(checkbox.checked, true);
  assert.equal(checkbox.disabled, false);
  checkbox.checked = false;
  await checkbox.onchange();
  assert.equal(preferences["sidebarShowTabAge.v1"], false);
  onChanged({"sidebarShowTabAge.v1": {newValue: true}}, "local");
  assert.equal(checkbox.checked, true);
  assert.equal(elements.get("sidebar-settings-status").textContent ?? "", "");
});

test("Settings asks before parking by default, warns about unsaved text, and saves the choice (#74)", async () => {
  const read = file => readFileSync(join(__dirname, "..", "extension", file), "utf8");
  const html = read("options.html");
  assert.match(
    html,
    /<input id="ask-before-parking" type="checkbox" aria-describedby="ask-before-parking-description"/,
  );
  const scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map(([, src]) => src);
  assert.ok(scripts.indexOf("park-preference.js") < scripts.indexOf("park-settings.js"));
  const messages = JSON.parse(read("_locales/en/messages.json"));
  assert.match(
    messages.optionsAskBeforeParkingDescription.message,
    /^When off, parking saves.*is lost without this reminder\./,
  );

  const elements = new Map();
  const document = {
    getElementById: id => {
      if (!elements.has(id)) elements.set(id, new Element("input"));
      return elements.get(id);
    },
  };
  const preferences = {};
  let onChanged;
  const browser = {
    storage: {
      local: {get: async () => ({...preferences}), set: async values => Object.assign(preferences, values)},
      onChanged: {
        addListener: listener => {
          onChanged = listener;
        },
      },
    },
  };
  const sandbox = pageContext({document, browser});
  for (const file of ["park-preference.js", "park-settings.js"]) vm.runInContext(read(file), sandbox);
  await new Promise(resolve => setImmediate(resolve));
  const checkbox = elements.get("ask-before-parking");
  assert.equal(checkbox.checked, true);
  assert.equal(checkbox.disabled, false);
  checkbox.checked = false;
  await checkbox.onchange();
  assert.equal(preferences["askBeforeParking.v1"], false);
  onChanged({"askBeforeParking.v1": {newValue: true}}, "local");
  assert.equal(checkbox.checked, true);
  assert.equal(elements.get("park-settings-status").textContent ?? "", "");
});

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
    runtime: {
      sendMessage: async message => {
        calls.push(structuredClone(message));
        if (message.reviewSettings === "update") grant = {...message};
        return {
          ok: true,
          result: {
            pending: null,
            grant,
            contexts: [
              {id: "one", name: "One"},
              {id: "two", name: "Two"},
            ],
          },
        };
      },
    },
    storage: {onChanged: {addListener: () => {}}},
  };
  const sandbox = pageContext({document, browser, setTimeout: () => 0, clearTimeout: () => {}});
  vm.runInContext(readFileSync(join(__dirname, "..", "extension", "review-settings.js"), "utf8"), sandbox);
  await vm.runInContext("renderReviewAccess()", sandbox);
  const get = document.getElementById;
  const checklist = () => get("review-contexts").querySelectorAll("input");
  assert.deepEqual(
    checklist().map(c => c.checked),
    [true, false],
  );
  get("review-all-contexts").checked = true;
  get("review-all-contexts").onchange();
  assert.equal(get("review-context-selection").hidden, true);
  get("review-all-contexts").checked = false;
  get("review-all-contexts").onchange();
  assert.equal(get("review-context-selection").hidden, false);
  assert.deepEqual(
    checklist().map(c => c.checked),
    [true, false],
  );
  get("review-select-all").onclick();
  assert.deepEqual(
    checklist().map(c => c.checked),
    [true, true],
  );
  get("review-deselect-all").onclick();
  assert.deepEqual(
    checklist().map(c => c.checked),
    [false, false],
  );
  get("review-all-contexts").checked = true;
  get("review-all-contexts").onchange();
  get("review-form").onsubmit({preventDefault() {}});
  await new Promise(resolve => setImmediate(resolve));
  const submitted = calls.find(c => c.reviewSettings === "update");
  assert.equal(submitted.allContexts, true);
  assert.deepEqual(submitted.contextIds, []);
  assert.equal(get("review-context-selection").hidden, true);
});

test("palette commands open the approval panel and event log without granting approval", async () => {
  const elements = new Map();
  const document = {
    getElementById: id => {
      if (!elements.has(id)) elements.set(id, new Element());
      return elements.get(id);
    },
  };
  const messages = [];
  const opened = [];
  let closed = false;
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
  const sandbox = pageContext({
    document,
    browser,
    window: {
      close: () => {
        closed = true;
      },
    },
  });
  vm.runInContext(readFileSync(join(__dirname, "..", "extension", "tab-actions.js"), "utf8"), sandbox);
  vm.runInContext(readFileSync(join(__dirname, "..", "extension", "tab-age.js"), "utf8"), sandbox);
  const source = readFileSync(join(__dirname, "..", "extension", "contexts.js"), "utf8");
  vm.runInContext(source.slice(0, source.indexOf("// ---------- Steps ----------")), sandbox);
  const entry = vm.runInContext("commandEntries().find(entry => entry.label === 'Approve action')", sandbox);
  await entry.run();
  assert.deepEqual(structuredClone(messages.at(-1)), {approvalScreen: "open"});
  assert.deepEqual(opened, []);
  assert.equal(closed, true);
  const log = vm.runInContext("commandEntries().find(entry => entry.label === 'Action event log')", sandbox);
  await log.run();
  assert.equal(opened[0], "moz-extension://test/events.html");
  const access = vm.runInContext("commandEntries().find(entry => entry.label === 'Manage read-only access')", sandbox);
  await access.run();
  assert.equal(opened[1], "moz-extension://test/options.html#review-heading");
  assert.equal(
    messages.some(message => message.actionSettings === "approve" || message.reviewSettings),
    false,
  );
});

test("approval panel removes approved requests without losing their execution state", async () => {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const record = {
    id: "request",
    state: "pending",
    expiresAt: Date.now() + 60000,
    code: "comparison",
    completed: 0,
    snapshots: [{id: "context", name: "Context", tabs: []}],
    steps: [
      {
        operation: {type: "note", contextId: "context", tabId: "tab", note: "new"},
        before: [{id: "context", tabs: [{id: "tab", title: "Tab", note: "old"}]}],
        tabs: [{id: "tab", title: "Tab", url: "https://example.com"}],
      },
    ],
  };
  const browser = {
    runtime: {
      sendMessage: async message => {
        if (message.actionSettings === "approve") record.state = "approved";
        return {ok: true, result: message.actionSettings === "status" ? record : {}};
      },
    },
    storage: {onChanged: {addListener: () => {}}},
  };
  const sandbox = pageContext({
    document: {getElementById: get, createElement: tag => new Element(tag)},
    browser,
    setTimeout: () => 0,
    clearTimeout: () => {},
  });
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

test("event log renders results and errors, updates on execution, and handles older receipts", async () => {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const text = element => [element.textContent ?? "", ...element.children.map(text)].join(" ");
  let entries = [];
  let onChange;
  const messages = [];
  const browser = {
    runtime: {
      sendMessage: async message => {
        messages.push(message);
        return {ok: true, result: structuredClone(entries)};
      },
    },
    storage: {
      onChanged: {
        addListener: callback => {
          onChange = callback;
        },
      },
    },
  };
  const sandbox = pageContext({
    document: {getElementById: get, createElement: tag => new Element(tag)},
    browser,
    setTimeout: () => 0,
    clearTimeout: () => {},
  });
  vm.runInContext(readFileSync(join(__dirname, "..", "extension", "events.js"), "utf8"), sandbox);
  await vm.runInContext("renderEvents()", sandbox);
  assert.equal(get("events-status").textContent, "No approved actions recorded.");
  entries = [
    {
      id: "action",
      state: "approved",
      completed: 0,
      total: 2,
      expiresAt: Date.now() + 60000,
      approvedAt: "2026-11-23T18:00:00Z",
      operations: [{type: "move", context: "<script>untrusted</script>", destination: "Documentation", tabs: 3}],
    },
  ];
  onChange({"actionAccess.v1": {}});
  await new Promise(resolve => setImmediate(resolve));
  let rows = get("events-list").children;
  assert.equal(rows.length, 1);
  assert.match(text(rows[0]), /Approved, awaiting execution/);
  assert.match(text(rows[0]), /Move 3 tabs/);
  assert.match(text(rows[0]), /<script>untrusted<\/script>/);
  assert.equal(
    rows[0].children.some(child => child.tagName === "script"),
    false,
  );
  rows[0].open = true;
  entries[0] = {
    ...entries[0],
    state: "failed",
    completed: 1,
    error: "The current step may have partially completed.",
    startedAt: "2026-11-23T18:01:00Z",
    finishedAt: "2026-11-23T18:01:01Z",
  };
  entries.push({id: "legacy", state: "succeeded", completed: 1, total: 1});
  onChange({"actionReceipts.v1": {}});
  await new Promise(resolve => setImmediate(resolve));
  rows = get("events-list").children;
  assert.equal(rows[0].open, true);
  assert.match(text(rows[0]), /Failed/);
  assert.match(text(rows[0]), /1 of 2 steps verified complete/);
  assert.match(text(rows[0]), /partially completed/);
  assert.match(text(rows[0]), /Execution finished/);
  assert.match(text(rows[1]), /Operation details were not retained/);
  rows[0].open = false;
  entries.push({
    id: "notes",
    state: "succeeded",
    completed: 2,
    total: 2,
    approvalMode: "unrestricted",
    operations: [
      {type: "note", context: "Documentation"},
      {type: "note", context: "Egress monitoring"},
    ],
  });
  onChange({"actionReceipts.v1": {}});
  await new Promise(resolve => setImmediate(resolve));
  rows = get("events-list").children;
  assert.equal(rows[0].open, false);
  assert.equal(rows[2].children[0].tagName, "summary");
  assert.match(text(rows[2].children[0]), /2 tab note edits/);
  assert.match(text(rows[2]), /prompts disabled/);
  assert.equal(get("events-count").textContent, "3");
  assert.equal(
    messages.every(message => message.actionSettings === "history"),
    true,
  );
});

test("settings offer explicit five-minute approval and a revoke control while hiding approved requests", async () => {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const record = {
    id: "request",
    state: "pending",
    expiresAt: Date.now() + 60000,
    code: "comparison",
    completed: 0,
    snapshots: [],
    steps: [],
  };
  let grant = null;
  const messages = [];
  const browser = {
    runtime: {
      sendMessage: async message => {
        messages.push(structuredClone(message));
        if (message.actionSettings === "approve-window") {
          assert.equal(message.id, undefined);
          assert.equal(message.scope, "all-clients");
          record.state = "approved";
          grant = {id: "window", expiresAt: Date.now() + 300000, scope: "all-clients"};
        }
        if (message.actionSettings === "revoke-window") {
          assert.equal(message.windowId, "window");
          grant = null;
        }
        return {
          ok: true,
          result:
            message.actionSettings === "window-status" ? grant : message.actionSettings === "status" ? record : {},
        };
      },
    },
    storage: {onChanged: {addListener: () => {}}},
  };
  const sandbox = pageContext({
    document: {getElementById: get, createElement: tag => new Element(tag)},
    browser,
    setTimeout: () => 0,
    clearTimeout: () => {},
  });
  vm.runInContext(readFileSync(join(__dirname, "..", "extension", "action-settings.js"), "utf8"), sandbox);
  await vm.runInContext("renderActionSettings()", sandbox);
  assert.equal(get("action-approve-window").hidden, false);
  assert.equal(get("action-window").hidden, true);
  await get("action-approve-window").onclick();
  assert.equal(get("action-window").hidden, false);
  assert.equal(get("action-details").hidden, true);
  assert.equal(get("action-approve-window").hidden, false);
  assert.equal(get("action-approve-window").disabled, true);
  await get("action-window-revoke").onclick();
  assert.equal(get("action-window").hidden, true);
  assert.ok(messages.some(message => message.actionSettings === "revoke-window"));
});

test("automatic approval is chosen per operation type before any request and reflects the saved state", async () => {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  let policy = {enabled: false, id: null, operations: []};
  const messages = [];
  const browser = {
    runtime: {
      sendMessage: async message => {
        messages.push(structuredClone(message));
        if (message.actionSettings === "set-policy") {
          assert.equal(message.policyId, policy.id);
          policy = {enabled: message.operations.length > 0, id: `p${messages.length}`, operations: message.operations};
        }
        return {ok: true, result: message.actionSettings === "policy" ? {...policy} : null};
      },
    },
    storage: {onChanged: {addListener: () => {}}},
  };
  const sandbox = pageContext({
    document: {getElementById: get, createElement: tag => new Element(tag)},
    browser,
    setTimeout: () => 0,
    clearTimeout: () => {},
  });
  vm.runInContext(readFileSync(join(__dirname, "..", "extension", "action-settings.js"), "utf8"), sandbox);
  await vm.runInContext("renderActionSettings()", sandbox);
  const types = ["move", "close", "note", "reparent"];
  assert.deepEqual(
    types.map(type => get(`policy-${type}`).checked),
    [false, false, false, false],
  );
  assert.equal(get("action-badge").textContent, "Approval required");
  get("policy-note").checked = true;
  get("policy-reparent").checked = true;
  await get("policy-reparent").onchange();
  assert.deepEqual([...policy.operations], ["note", "reparent"]);
  assert.equal(get("action-badge").textContent, "Partly automatic");
  assert.equal(get("action-approve-window").disabled, false, "a window still covers the other types");
  for (const type of types) get(`policy-${type}`).checked = true;
  await get("policy-move").onchange();
  assert.equal(get("action-badge").textContent, "Always allowed");
  assert.match(get("action-state").textContent, /Approval prompts are disabled/);
  for (const type of types) get(`policy-${type}`).checked = false;
  await get("policy-close").onchange();
  assert.equal(policy.enabled, false);
  assert.equal(get("action-state").textContent, "No actions awaiting approval.");
  assert.equal(messages.filter(message => message.actionSettings === "set-policy").length, 3);
});

test("a delayed settings response cannot replace the latest approval policy display", async () => {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  let first = true;
  let release;
  const browser = {
    runtime: {
      sendMessage: async message => {
        if (message.actionSettings !== "policy") return {ok: true, result: null};
        if (first) {
          first = false;
          return new Promise(resolve => {
            release = () => resolve({ok: true, result: {enabled: false, id: null}});
          });
        }
        return {ok: true, result: {enabled: true, id: "policy"}};
      },
    },
    storage: {onChanged: {addListener: () => {}}},
  };
  const sandbox = pageContext({
    document: {getElementById: get, createElement: tag => new Element(tag)},
    browser,
    setTimeout: () => 0,
    clearTimeout: () => {},
  });
  vm.runInContext(readFileSync(join(__dirname, "..", "extension", "action-settings.js"), "utf8"), sandbox);
  await vm.runInContext("renderActionSettings()", sandbox);
  assert.equal(get("policy-close").checked, true);
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(get("policy-close").checked, true);
});

test("five-minute approval starts directly from settings without any request", async () => {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  let grant = null;
  const messages = [];
  const browser = {
    runtime: {
      sendMessage: async message => {
        messages.push(message);
        if (message.actionSettings === "approve-window")
          grant = {id: "window", scope: "all-clients", expiresAt: Date.now() + 300000};
        if (message.actionSettings === "revoke-window") grant = null;
        return {
          ok: true,
          result:
            message.actionSettings === "policy"
              ? {enabled: false}
              : message.actionSettings === "window-status"
                ? grant
                : null,
        };
      },
    },
    storage: {onChanged: {addListener: () => {}}},
  };
  const sandbox = pageContext({
    document: {getElementById: get, createElement: tag => new Element(tag)},
    browser,
    setTimeout: () => 0,
    clearTimeout: () => {},
  });
  vm.runInContext(readFileSync(join(__dirname, "..", "extension", "action-settings.js"), "utf8"), sandbox);
  await vm.runInContext("renderActionSettings()", sandbox);
  assert.equal(get("action-approve-window").hidden, false);
  assert.equal(get("action-approve-window").disabled, false);
  assert.match(get("action-window-help").textContent, /No pending request is required/);
  await get("action-approve-window").onclick();
  assert.equal(get("action-window").hidden, false);
  assert.equal(get("action-approve-window").disabled, true);
  assert.equal(get("action-badge").textContent, "Temporarily allowed");
  assert.match(get("action-window-state").textContent, /all local clients/);
  assert.equal(messages.find(message => message.actionSettings === "approve-window").id, undefined);
  assert.equal(messages.find(message => message.actionSettings === "approve-window").scope, "all-clients");
  await get("action-window-revoke").onclick();
  assert.equal(get("action-window").hidden, true);
  assert.equal(get("action-approve-window").disabled, false);
});

test("legacy tag permission never selects full-note access and saving uses the explicit note choice", async () => {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const calls = [];
  let grant = {contextIds: ["one"], includeTags: true, allContexts: true};
  const browser = {
    runtime: {
      sendMessage: async message => {
        calls.push(message);
        if (message.reviewSettings === "update") grant = {...message};
        return {ok: true, result: {grant, pending: null, contexts: [{id: "one", name: "One"}]}};
      },
    },
    storage: {onChanged: {addListener: () => {}}},
  };
  const sandbox = pageContext({
    document: {getElementById: get, createElement: tag => new Element(tag)},
    browser,
    setTimeout: () => 0,
    clearTimeout: () => {},
  });
  vm.runInContext(readFileSync(join(__dirname, "..", "extension", "review-settings.js"), "utf8"), sandbox);
  await vm.runInContext("renderReviewAccess()", sandbox);
  assert.equal(get("review-notes").checked, false);
  assert.equal(get("review-badge").textContent, "Connected");
  assert.equal(get("read-legacy-tags").hidden, false);
  get("review-notes").checked = true;
  get("review-form").onsubmit({preventDefault() {}});
  await new Promise(resolve => setImmediate(resolve));
  const saved = calls.find(call => call.reviewSettings === "update");
  assert.equal(saved.includeNotes, true);
  assert.equal(saved.includeTags, false);
  assert.equal(get("read-legacy-tags").hidden, true);
});

test("saved contexts stay off for an existing grant until the user saves the opt-in", async () => {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const updates = [];
  let grant = {contextIds: ["one"], allContexts: true, includeNotes: true};
  const browser = {
    runtime: {
      sendMessage: async message => {
        if (message.reviewSettings === "update") {
          updates.push(message);
          grant = {...message};
        }
        return {ok: true, result: {grant, pending: null, contexts: [{id: "one", name: "One"}]}};
      },
    },
    storage: {onChanged: {addListener: () => {}}},
  };
  const sandbox = pageContext({
    document: {getElementById: get, createElement: tag => new Element(tag)},
    browser,
    setTimeout: () => 0,
    clearTimeout: () => {},
  });
  vm.runInContext(readFileSync(join(__dirname, "..", "extension", "review-settings.js"), "utf8"), sandbox);
  const submit = async () => {
    get("review-form").onsubmit({preventDefault() {}});
    await new Promise(resolve => setImmediate(resolve));
  };
  await vm.runInContext("renderReviewAccess()", sandbox);
  assert.equal(get("review-saved").checked, false);
  assert.match(get("review-state").textContent, /Only open contexts can be read/);
  await submit();
  assert.equal(updates[0].includeSaved, false, "saving other choices does not opt in");
  get("review-saved").checked = true;
  await submit();
  assert.equal(updates[1].includeSaved, true);
  assert.equal(get("review-saved").checked, true);
  assert.match(get("review-state").textContent, /includes saved contexts/);
});

test("General lists Sidebar, Search, Keyboard shortcuts, then Tabs & contexts, and every card has a navigation entry (#120)", () => {
  const html = readFileSync(join(__dirname, "..", "extension", "options.html"), "utf8");
  const general = html.slice(html.indexOf('id="general-heading"'), html.indexOf('id="security-heading"'));
  assert.deepEqual(
    [...general.matchAll(/<h3 id="[^"]+" data-i18n="(\w+)"/g)].map(match => match[1]),
    ["optionsSidebar", "optionsSearch", "optionsKeyboardShortcuts", "optionsTabsAndContexts"],
  );
  const tabsAndContexts = general.slice(general.indexOf('id="tabs-contexts-heading"'));
  assert.ok(tabsAndContexts.includes('id="follow-moved-tabs"') && tabsAndContexts.includes('id="ask-before-parking"'));
  const nav = html.slice(html.indexOf('<nav class="settings-nav"'), html.indexOf("</nav>"));
  assert.deepEqual(
    [...nav.matchAll(/href="#([\w-]+)"/g)].map(match => match[1]),
    ["general-heading", "bridge-heading", "clients-heading", "review-heading", "action-heading"],
  );
});

test("the protocol 2 read-only section shows only while an old bridge's grant or pairing uses it", async () => {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  let status = {grant: null, pending: null, contexts: []};
  const sandbox = pageContext({
    document: {getElementById: get, createElement: tag => new Element(tag)},
    browser: {
      runtime: {sendMessage: async () => ({ok: true, result: status})},
      storage: {onChanged: {addListener: () => {}}},
    },
    setTimeout: () => 0,
    clearTimeout: () => {},
  });
  vm.runInContext(readFileSync(join(__dirname, "..", "extension", "review-settings.js"), "utf8"), sandbox);
  await vm.runInContext("renderReviewAccess()", sandbox);
  assert.equal(get("review-section").hidden, true);
  assert.equal(get("review-nav").hidden, true);
  status = {grant: {contextIds: [], allContexts: true}, pending: null, contexts: []};
  await vm.runInContext("renderReviewAccess()", sandbox);
  assert.equal(get("review-section").hidden, false);
  assert.equal(get("review-nav").hidden, false);
});
