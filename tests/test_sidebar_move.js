"use strict";

// The sidebar's Move to… dialog: a filter field over the destination contexts.
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const vm = require("node:vm");
const {pageContext} = require("./helpers/i18n");
const {sessionStorage} = require("./helpers/session-storage");

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
};

function fakeDocument() {
  const registry = new Map();
  const document = {activeElement: null, hasFocus: () => false, addEventListener() {}};
  class Node {
    constructor(tag = "div") {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.attributes = {};
      this.hidden = false;
      this.disabled = false;
      this.checked = false;
      this.value = "";
      this.text = "";
      this.open = false;
      this.style = {};
    }
    get id() {
      return this.attributes.id ?? "";
    }
    set id(value) {
      this.attributes.id = value;
      registry.set(value, this);
    }
    get textContent() {
      return this.text + this.children.map(child => child.textContent).join("");
    }
    set textContent(value) {
      this.text = String(value);
      this.children = [];
    }
    append(...nodes) {
      this.children.push(...nodes);
    }
    replaceChildren(...nodes) {
      this.text = "";
      this.children = [...nodes];
    }
    setAttribute(key, value) {
      if (key === "id") this.id = String(value);
      else this.attributes[key] = String(value);
    }
    getAttribute(key) {
      return this.attributes[key] ?? null;
    }
    removeAttribute(key) {
      delete this.attributes[key];
    }
    addEventListener() {}
    contains() {
      return false;
    }
    insertBefore() {}
    select() {}
    focus() {
      document.activeElement = this;
    }
    scrollIntoView() {}
    getBoundingClientRect() {
      return {width: 0};
    }
    get classList() {
      return {toggle() {}, remove() {}};
    }
    querySelector(selector) {
      for (const child of this.children) {
        if (selector === `.${child.className}`) return child;
        const found = child.querySelector?.(selector);
        if (found) return found;
      }
      return null;
    }
    showModal() {
      this.open = true;
    }
    close() {
      this.open = false;
    }
  }
  document.getElementById = id => {
    if (!registry.has(id)) new Node().id = id;
    return registry.get(id);
  };
  document.createElement = tag => new Node(tag);
  return document;
}

const contexts = [
  {id: "alpha", name: "Project Alpha", windowId: 7, tabs: 3},
  {id: "trip", name: "Trip planning", windowId: null, tabs: 1},
  {id: "research", name: "Alpha research", windowId: null, tabs: 2},
];

function sidebar({platform = "Linux", session = {}} = {}) {
  const document = fakeDocument();
  const events = new Proxy({}, {get: () => ({addListener() {}})});
  const browser = {
    tabs: events,
    tabGroups: events,
    contextualIdentities: {query: async () => []},
    storage: {onChanged: events.onChanged, session: sessionStorage(session)},
    runtime: events,
    windows: {
      onRemoved: events.onRemoved,
      getCurrent: () => new Promise(() => {}),
    },
  };
  const context = pageContext({
    document,
    browser,
    window: {addEventListener() {}},
    setInterval() {},
    BroadcastChannel: class {},
    performance: {now: () => 0},
    getComputedStyle: () => ({}),
    navigator: {platform},
    setTimeout() {},
    clearTimeout() {},
  });
  const run = code => vm.runInContext(code, context);
  run(readFileSync(join(__dirname, "../extension/search-match.js"), "utf8"));
  run(readFileSync(join(__dirname, "../extension/shortcuts.js"), "utf8"));
  run(readFileSync(join(__dirname, "../extension/drafts.js"), "utf8"));
  run(readFileSync(join(__dirname, "../extension/draft-line.js"), "utf8"));
  run(readFileSync(join(__dirname, "../extension/park-loss.js"), "utf8"));
  run(readFileSync(join(__dirname, "../extension/keep-keyboard.js"), "utf8"));
  run(readFileSync(join(__dirname, "../extension/status-line.js"), "utf8"));
  run(readFileSync(join(__dirname, "../extension/container-marks.js"), "utf8"));
  run(readFileSync(join(__dirname, "../extension/split-view.js"), "utf8"));
  run(readFileSync(join(__dirname, "../extension/sidebar.js"), "utf8"));
  const calls = [];
  context.recordCall = (method, params) => {
    calls.push(structuredClone({method, params}));
    return {moved: params.tabIds?.length};
  };
  run("call = async (method, params) => recordCall(method, params); render = async () => {};");
  context.targets = contexts;
  run("moveTargets = targets");
  const get = id => document.getElementById(id);
  const search = get("move-search");
  const key = (name, extra = {}) => {
    const event = {
      key: name,
      code: extra.code ?? "",
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
      ...extra,
    };
    search.onkeydown(event);
    if (!event.defaultPrevented) get("move-dialog").onkeydown?.(event);
    return event;
  };
  const type = text => {
    search.value = text;
    search.oninput();
  };
  const options = () =>
    get("move-context").children.map(
      option => option.children.find(child => child.className === "move-name").textContent,
    );
  const highlighted = () => {
    const index = get("move-context").children.findIndex(option => option.getAttribute("aria-selected") === "true");
    return index < 0 ? null : options()[index];
  };
  return {run, get, search, key, type, options, highlighted, calls, document};
}

test("opening Move to… focuses an empty filter listing every destination with the first highlighted", () => {
  const {run, get, search, options, highlighted, document} = sidebar();
  run('showMoveDialog([{id: "t1"}])');
  assert.equal(get("move-dialog").open, true);
  assert.equal(document.activeElement, search);
  assert.equal(search.value, "");
  assert.deepEqual(options(), ["Project Alpha", "Trip planning", "Alpha research"]);
  assert.equal(highlighted(), "Project Alpha");
  assert.equal(search.getAttribute("aria-activedescendant"), get("move-context").children[0].id);
  assert.equal(get("move-children").checked, false);
});

test("typing filters with the palette's rules, arrows move the highlight, and Enter moves there", async () => {
  const {run, get, key, type, options, highlighted, calls} = sidebar();
  run('showMoveDialog([{id: "t1"}, {id: "t2"}])');
  type("alpha");
  assert.deepEqual(options(), ["Alpha research", "Project Alpha", "New context “alpha”"]);
  assert.equal(highlighted(), "Alpha research");
  assert.equal(key("ArrowDown").defaultPrevented, true);
  assert.equal(highlighted(), "Project Alpha");
  key("ArrowDown");
  key("ArrowDown");
  assert.equal(highlighted(), "New context “alpha”");
  key("ArrowUp");
  key("ArrowUp");
  key("ArrowUp");
  assert.equal(highlighted(), "Alpha research");
  key("ArrowDown");
  assert.equal(key("Enter").defaultPrevented, true);
  await settle();
  assert.equal(get("move-dialog").open, false);
  assert.deepEqual(calls, [
    {method: "tab.move", params: {contextId: "alpha", tabIds: ["t1", "t2"], includeDescendants: false}},
  ]);
  assert.equal(get("status").textContent, "Moved 2 tabs to “Project Alpha”.");
});

test("typed text that names no context is offered as a new context and moves the tabs there", async () => {
  const {run, get, key, type, options, highlighted, calls} = sidebar();
  run('savedContextName = "Current"');
  run('showMoveDialog([{id: "t1"}, {id: "t2"}], true)');
  assert.deepEqual(
    options(),
    ["Project Alpha", "Trip planning", "Alpha research"],
    "no new-context row until a name is typed",
  );
  type("alpha");
  assert.deepEqual(options(), ["Alpha research", "Project Alpha", "New context “alpha”"]);
  type("trip planning");
  assert.deepEqual(options(), ["Trip planning"], "an existing name is not offered as a new context");
  type("current");
  assert.deepEqual(options(), [], "nor is the current context's name");
  type("  Reading list ");
  assert.deepEqual(options(), ["New context “Reading list”"]);
  assert.equal(highlighted(), "New context “Reading list”");
  assert.equal(get("move-submit").disabled, false);
  key("Enter");
  await settle();
  assert.equal(get("move-dialog").open, false);
  assert.deepEqual(calls, [
    {method: "tab.move", params: {newContextName: "Reading list", tabIds: ["t1", "t2"], includeDescendants: true}},
  ]);
  assert.equal(get("status").textContent, "Moved 2 tabs to “Reading list”.");
});

test("Move to… opens even when no other context exists, so a new one can be created", () => {
  const {run, get, type, options} = sidebar();
  run("moveTargets = []");
  run('showMoveDialog([{id: "t1"}])');
  assert.equal(get("move-dialog").open, true);
  assert.equal(get("move-empty").hidden, false);
  assert.equal(get("move-empty").textContent, "Type a name to create a context.");
  type("Fresh");
  assert.deepEqual(options(), ["New context “Fresh”"]);
  assert.equal(get("move-empty").hidden, true);
  type("n".repeat(81));
  assert.equal(get("move-empty").textContent, "No destinations match.");
});

test("no match shows the empty state, disables Move, and Enter does nothing", async () => {
  const {run, get, key, type, options, highlighted, calls} = sidebar();
  run('showMoveDialog([{id: "t1"}])');
  assert.equal(get("move-empty").hidden, true);
  type("n".repeat(81));
  assert.deepEqual(options(), []);
  assert.equal(highlighted(), null);
  assert.equal(get("move-empty").hidden, false);
  assert.equal(get("move-submit").disabled, true);
  key("Enter");
  await settle();
  assert.equal(get("move-dialog").open, true);
  assert.deepEqual(calls, []);
  type("trip");
  assert.equal(get("move-empty").hidden, true);
  assert.equal(get("move-submit").disabled, false);
});

test("Alt+D toggles Include descendants, Move branch pre-checks it, and Esc closes without moving", async () => {
  const {run, get, key, calls} = sidebar();
  run('showMoveDialog([{id: "t1"}], true)');
  assert.equal(get("move-children").checked, true);
  assert.equal(key("∂", {code: "KeyD", altKey: true}).defaultPrevented, true);
  assert.equal(get("move-children").checked, false);
  key("∂", {code: "KeyD", altKey: true});
  assert.equal(get("move-children").checked, true);
  key("d", {code: "KeyD"});
  assert.equal(get("move-children").checked, true);
  key("Escape");
  await settle();
  assert.equal(get("move-dialog").open, false);
  assert.deepEqual(calls, []);
});

test("the title says branch while Include descendants is checked (#113)", () => {
  const {run, get, key} = sidebar();
  run('showMoveDialog([{id: "t1"}], true)');
  assert.equal(get("move-title").textContent, "Move branch");
  key("∂", {code: "KeyD", altKey: true});
  assert.equal(get("move-title").textContent, "Move tab");
  get("move-children").checked = true;
  get("move-children").onchange();
  assert.equal(get("move-title").textContent, "Move branch");
  run('showMoveDialog([{id: "t1"}, {id: "t2"}])');
  assert.equal(get("move-title").textContent, "Move 2 tabs");
  key("∂", {code: "KeyD", altKey: true});
  assert.equal(get("move-title").textContent, "Move 2 branches");
});

test("the Include descendants key is written the platform's way (#113, #92)", () => {
  for (const [platform, caps, name] of [
    ["Linux", ["Ctrl", "D"], "Control+D"],
    ["MacIntel", ["⌘", "D"], "Meta+D"],
  ]) {
    const {get} = sidebar({platform});
    assert.deepEqual(
      get("move-children-key").children.map(cap => cap.textContent),
      caps,
    );
    assert.equal(get("move-children").getAttribute("aria-keyshortcuts"), name);
  }
});

test("Mod+D toggles Include descendants once per press, but not for a group (#92)", () => {
  for (const [platform, modifier] of [
    ["Linux", "ctrlKey"],
    ["MacIntel", "metaKey"],
  ]) {
    const {run, get, key} = sidebar({platform});
    const press = extra => key("d", {code: "KeyD", [modifier]: true, ...extra}).defaultPrevented;
    run('showMoveDialog([{id: "t1"}])');
    assert.equal(press({isComposing: true}), false);
    assert.equal(press(), true);
    assert.equal(press({repeat: true}), true);
    assert.equal(get("move-children").checked, true);
    run("requestedGroup = {id: 1}");
    assert.equal(press(), true, "the key is kept from Firefox");
    assert.equal(get("move-children").checked, true);
  }
});

test("holding the Enter that opened the dialog moves nothing (#92)", async () => {
  const {run, get, key, calls} = sidebar();
  run('showMoveDialog([{id: "t1"}])');
  assert.equal(key("Enter", {repeat: true}).defaultPrevented, true);
  await settle();
  assert.equal(get("move-dialog").open, true);
  assert.deepEqual(calls, []);
});

test("holding Alt+D toggles Include descendants once and types nothing", () => {
  const {run, get, key} = sidebar();
  run('showMoveDialog([{id: "t1"}])');
  key("∂", {code: "KeyD", altKey: true});
  assert.equal(key("∂", {code: "KeyD", altKey: true, repeat: true}).defaultPrevented, true);
  assert.equal(get("move-children").checked, true);
});

test("reopening resets the filter, and clicking a destination moves immediately", async () => {
  const {run, get, search, type, options, highlighted, calls} = sidebar();
  run('showMoveDialog([{id: "t1"}])');
  type("trip");
  get("move-dialog").close();
  run('showMoveDialog([{id: "t1"}])');
  assert.equal(search.value, "");
  assert.equal(options().length, 3);
  get("move-context").children[2].onclick();
  assert.equal(highlighted(), "Alpha research");
  assert.equal(get("move-dialog").open, false);
  await settle();
  assert.deepEqual(
    calls.map(entry => entry.params.contextId),
    ["research"],
  );
});

test("destinations show whether they are open or saved, with full names available on hover", () => {
  const {run, get} = sidebar();
  run('showMoveDialog([{id: "t1"}])');
  const [open, saved] = get("move-context").children;
  assert.equal(open.children.find(child => child.className === "move-dot open")?.getAttribute("aria-hidden"), "true");
  assert.equal(saved.children.find(child => child.className === "move-dot saved")?.getAttribute("aria-hidden"), "true");
  assert.equal(open.children.find(child => child.className === "move-meta").textContent, "3 tabs");
  assert.equal(saved.children.find(child => child.className === "move-meta").textContent, "Saved · 1 tab");
  assert.equal(open.getAttribute("title"), "Project Alpha");
  assert.equal(open.getAttribute("role"), "option");
});

test("context notes appear as single-line excerpts and match searches in Move to…", () => {
  const {run, get, type, options} = sidebar();
  run(
    'moveTargets = [{id: "alpha", name: "Project Alpha", windowId: 7, tabs: 3, note: "Sprint 42\\nAuth migration"}, {id: "trip", name: "Trip planning", windowId: null, tabs: 1, note: ""}]',
  );
  run('showMoveDialog([{id: "t1"}])');
  const [alpha, trip] = get("move-context").children;
  assert.equal(alpha.className, "has-note");
  const note = alpha.children.find(child => child.className === "move-note");
  assert.equal(note?.textContent, "Sprint 42 Auth migration");
  assert.equal(note?.getAttribute("title"), "Sprint 42\nAuth migration");
  assert.equal(
    trip.children.find(child => child.className === "move-note"),
    undefined,
  );

  type("migration");
  assert.deepEqual(options(), ["Project Alpha", "New context “migration”"]);
});

test("keys that confirm an IME composition neither move the highlight nor commit the move", async () => {
  const {run, get, key, type, highlighted, calls} = sidebar();
  run('showMoveDialog([{id: "t1"}])');
  type("とうきょう");
  type("");
  key("ArrowDown", {isComposing: true});
  assert.equal(highlighted(), "Project Alpha");
  assert.equal(key("Enter", {isComposing: true}).defaultPrevented, false);
  key("Escape", {isComposing: true});
  await settle();
  assert.equal(get("move-dialog").open, true);
  assert.deepEqual(calls, []);
});

const noteKey = (get, extra) => {
  const event = {
    key: "Enter",
    isComposing: false,
    metaKey: false,
    ctrlKey: false,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    ...extra,
  };
  get("note-form").onkeydown(event);
  return event;
};

for (const [name, modifier] of [
  ["Cmd+Enter", {metaKey: true}],
  ["Ctrl+Enter", {ctrlKey: true}],
]) {
  test(`${name} in the tab note dialog saves the note`, async () => {
    const {run, get, calls} = sidebar();
    run('editNote({id: "t1", note: "Old"})');
    get("tab-note").value = "Main repo for the Context Tree.";
    assert.equal(noteKey(get, modifier).defaultPrevented, true);
    await settle();
    assert.equal(get("note-dialog").open, false);
    assert.deepEqual(calls, [{method: "tab.note.set", params: {tabId: "t1", note: "Main repo for the Context Tree."}}]);
  });
}

test("plain Enter in the tab note dialog adds a line instead of saving", async () => {
  const {run, get, calls} = sidebar();
  run('editNote({id: "t1"})');
  assert.equal(noteKey(get).defaultPrevented, false);
  await settle();
  assert.equal(get("note-dialog").open, true);
  assert.deepEqual(calls, []);
});

test("opening another tab note clears an error from the previous dialog", async () => {
  const {run, get} = sidebar();
  run('call = async () => { throw new Error("Tab no longer exists."); }');
  run('editNote({id: "t1", note: "First note"})');
  await run("saveNote()");
  assert.equal(get("note-status").textContent, "Tab no longer exists.");

  get("note-dialog").close();
  run("call = async () => ({})");
  run('editNote({id: "t2", note: "Second note"})');
  assert.equal(get("note-status").textContent, "");
  assert.equal(get("note-dialog").open, true);
  assert.equal(get("tab-note").value, "Second note");
});

test("Cmd+Enter while composing text in the tab note does not save", async () => {
  const {run, get, calls} = sidebar();
  run('editNote({id: "t1"})');
  assert.equal(noteKey(get, {metaKey: true, isComposing: true}).defaultPrevented, false);
  await settle();
  assert.equal(get("note-dialog").open, true);
  assert.deepEqual(calls, []);
});

test("Save note shows the platform's save shortcut", () => {
  assert.deepEqual(
    sidebar()
      .get("save-note-key")
      .children.map(cap => cap.textContent),
    ["Ctrl", "↵"],
  );
  assert.deepEqual(
    sidebar({platform: "MacIntel"})
      .get("save-note-key")
      .children.map(cap => cap.textContent),
    ["⌘", "↵"],
  );
});

test("Move to… finds a Polish name typed without Polish letters (#258)", () => {
  const {run, type, options, highlighted} = sidebar();
  run('moveTargets = [{id: "l", name: "Wyjazd do Łodzi", windowId: null, tabs: 1}]');
  run('showMoveDialog([{id: "t1"}])');
  for (const text of ["lodzi", "łodzi"]) {
    type(text);
    assert.deepEqual(options(), ["Wyjazd do Łodzi", `New context “${text}”`]);
    assert.equal(highlighted(), "Wyjazd do Łodzi");
  }
});

test("text that Esc or a closed sidebar leaves in a field is offered there again, and Cancel gives it up (#460)", async () => {
  const session = {};
  const tab = '{id: "t1", title: "Page", note: "Old"}';
  const group = '{id: 7, title: "Work", note: ""}';
  for (const [open, field, line, cancel] of [
    [`editNote(${tab})`, "tab-note", "note-draft", "cancel-note"],
    [`editGroupNote(${group})`, "tab-note", "note-draft", "cancel-note"],
    ['savedContextId = "here"; savedContextNote = ""; editContextNote()', "tab-note", "note-draft", "cancel-note"],
    [`editTabName(${tab})`, "tab-name", "tab-name-draft", "cancel-tab-name"],
    [`showGroupDialog({group: ${group}})`, "group-name", "group-draft", "cancel-group"],
    [
      'savedContextId = "here"; savedContextNote = ""; showArchiveDialog()',
      "archive-note",
      "archive-draft",
      "cancel-archive",
    ],
    [
      'windowId = 1; savedContextId = "here"; savedContextName = "Here"; setRenaming(true)',
      "name",
      "name-draft",
      "cancel-rename",
    ],
  ]) {
    const page = () => {
      const h = sidebar({session});
      h.run(open);
      return h;
    };
    const before = page();
    const shown = before.get(field).value;
    assert.equal(before.get(line).hidden, true, open);
    before.get(field).value = "Unfinished";
    before.get(field).oninput();
    // The sidebar closed, and opens again.
    await settle();
    const opened = sidebar({session});
    await opened.run("Drafts.ready");
    opened.run(open);
    assert.equal(opened.get(field).value, "Unfinished", open);
    assert.equal(opened.get(line).hidden, false, open);
    opened.get(cancel).onclick();
    await settle();
    assert.deepEqual(session, {}, open);
    opened.run(open);
    assert.deepEqual([opened.get(field).value, opened.get(line).hidden], [shown, true], open);
  }
});

test("a note saved in the sidebar leaves no draft, and one that could not be saved does (#460)", async () => {
  const session = {};
  const {run, get} = sidebar({session});
  run('editNote({id: "t1", note: "Old"})');
  get("tab-note").value = "New";
  get("tab-note").oninput();
  run('call = async () => { throw new Error("no"); }');
  await run("saveNote()");
  assert.equal(session["draft:note:tab:t1"].text, "New");
  run("call = async () => ({})");
  await run("saveNote()");
  await settle();
  assert.deepEqual(session, {});
});

test("a second Enter in the sidebar does not save a draft that nobody has seen again (#460)", async () => {
  const session = {};
  const tab = '{id: "t1", title: "Page", note: "Old"}';
  for (const [open, field] of [
    [`editTabName(${tab})`, "tab-name"],
    ['showGroupDialog({group: {id: 7, title: "Work"}})', "group-name"],
    ['windowId = 1; savedContextId = "here"; savedContextName = "Here"; setRenaming(true)', "name"],
    [`editNote(${tab})`, "tab-note"],
    ['savedContextId = "here"; savedContextNote = ""; showArchiveDialog()', "archive-note"],
  ]) {
    const {run, get} = sidebar({session});
    run(`performance = {now: () => 1000}; ${open}`);
    get(field).value = "Given up";
    get(field).oninput();
    // Whether the form gets the key.
    const press = timeStamp => {
      const event = {key: "Enter", ctrlKey: true, timeStamp, prevented: false, stopped: false};
      event.preventDefault = () => {
        event.prevented = true;
      };
      event.stopPropagation = () => {
        event.stopped = true;
      };
      get(field).onkeydown(event);
      return !event.prevented && !event.stopped;
    };
    assert.equal(press(1100), true, `${field}: typed just now`);
    run(open);
    assert.equal(get(field).value, "Given up");
    assert.equal(press(1150), false, field);
    assert.equal(press(1600), true, field);
    get(field).onpointerdown();
    assert.equal(press(1150), true, `${field}: after a click`);
  }
});
