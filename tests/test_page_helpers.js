"use strict";

// Small shared modules used by extension pages and the background script:
// tab-age.js, analytics.js, search-preferences.js, events.js and tab-links.js.

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {createClock, createFirefox, loadBackground, loadScript, settle} = require("./helpers/firefox");

const MINUTE = 60000;
const DAY = 1440 * MINUTE;

test("tab ages round down to minutes, hours and days and never go negative", () => {
  const {run} = loadScript("tab-age.js");
  const label = elapsed => run(`ageLabel(0, ${elapsed})`);
  assert.deepEqual([-5000, 0, 59999, MINUTE, 59 * MINUTE, 60 * MINUTE, DAY - 1, DAY, 9 * DAY + 1].map(label), [
    "now",
    "now",
    "now",
    "1m",
    "59m",
    "1h",
    "23h",
    "1d",
    "9d",
  ]);
});

test("age badges classify recent, week-old and older tabs and expose the exact time", () => {
  const created = [];
  const document = {
    createElement: tag => {
      const element = {tagName: tag, dataset: {}};
      created.push(element);
      return element;
    },
  };
  const {run, sandbox} = loadScript("tab-age.js", {document});
  const opened = Date.UTC(2026, 0, 1, 9, 30);
  sandbox.opened = opened;
  const badge = run(`tabAge({openedAt: opened}, opened + ${2 * 60 * MINUTE})`);
  assert.equal(badge.tagName, "time");
  assert.equal(badge.dateTime, "2026-01-01T09:30:00.000Z");
  assert.equal(badge.textContent, "2h");
  assert.equal(badge.dataset.age, "recent");
  assert.match(badge.title, /^Opened /);
  sandbox.badge = badge;
  run(`updateAge(badge, opened + ${3 * DAY})`);
  assert.deepEqual([badge.textContent, badge.dataset.age], ["3d", "week"]);
  run(`updateAge(badge, opened + ${7 * DAY})`);
  assert.equal(badge.dataset.age, "older");
  assert.deepEqual(
    ["{openedAt: 1}", "{openedAt: 0}", "{openedAt: null}", "{}", "{openedAt: NaN}"].map(tab =>
      run(`hasTabAge(${tab})`),
    ),
    [true, false, false, false, false],
  );
});

test("analytics day keys use the local calendar and the window spans month and year boundaries", () => {
  const {run} = loadScript("analytics.js");
  assert.equal(run("analyticsDayKey(new Date(2026, 0, 5, 23, 59))"), "2026-01-05");
  const dates = run("analyticsDates(3, new Date(2026, 0, 1, 12)).map(analyticsDayKey)");
  assert.deepEqual([...dates], ["2026-01-01", "2025-12-31", "2025-12-30"]);
  assert.equal(run("analyticsDates(30).length"), 30);
});

test("analytics ignores unknown actions and never fails the command it records", async () => {
  const firefox = createFirefox({clock: createClock(new Date(2026, 5, 10, 8).getTime())});
  const h = loadBackground(firefox);
  const warnings = [];
  h.sandbox.console = {warn: (...args) => warnings.push(args)};
  await h.call("recordAnalytics", "tab.delete-everything");
  await h.call("recordAnalytics", "tree.get");
  assert.equal(firefox.storage["actionAnalytics.v1"], undefined);
  await h.call("recordAnalytics", "tab.fold");
  assert.deepEqual(firefox.storage["actionAnalytics.v1"], {"2026-06-10": {"tab.fold": 1}});
  firefox.fault.storageSet = values => "actionAnalytics.v1" in values;
  const {windowId} = firefox.openWindow([{url: "https://example.com", metadata: {id: "a", parentId: null}}]);
  const reply = await h.request("tab.fold", {windowId, tabId: "a", folded: true});
  assert.equal(reply.ok, true, "a storage failure in analytics must not fail the command");
  assert.equal(warnings.length, 1);
});

test("every tool step type maps to a counted analytics action", () => {
  const {run} = loadScript("analytics.js");
  const unmapped = run("[...TOOL_ANALYTICS_ACTIONS.values()].filter(action => !ANALYTICS_ACTIONS.has(action))");
  assert.deepEqual([...unmapped], []);
});

function preferences({stored = {}, granted = false, allow = true} = {}) {
  const values = {...stored};
  const browser = {
    storage: {
      local: {
        get: async keys => structuredClone(Object.fromEntries([keys].flat().map(key => [key, values[key]]))),
        set: async update => {
          Object.assign(values, structuredClone(update));
        },
      },
    },
    permissions: {
      contains: async () => granted,
      request: async () => {
        granted ||= allow;
        return allow;
      },
    },
  };
  return {values, ...loadScript(["shortcuts.js", "search-preferences.js"], {browser})};
}

test("bookmark search is on only when both the preference and the permission are present", async () => {
  for (const [stored, granted, expected] of [
    [true, true, true],
    [true, false, false],
    [false, true, false],
    [undefined, true, false],
  ]) {
    const {run} = preferences({stored: {"searchIncludeBookmarks.v1": stored}, granted});
    assert.equal(await run("SearchPreferences.load()"), expected, `${stored}/${granted}`);
  }
  const denied = preferences({allow: false});
  await assert.rejects(denied.run("SearchPreferences.set(true)"), /Allow bookmark access/);
  assert.equal(denied.values["searchIncludeBookmarks.v1"], undefined);
  const off = preferences({allow: false});
  assert.equal(await off.run("SearchPreferences.set(false)"), false, "turning off never prompts");
});

const v1 = shortcuts => ({stored: {"searchShortcuts.v1": shortcuts}});
const readShortcuts = async (run, mac = false) => structuredClone(await run(`SearchShortcuts.read(${mac})`));

test("search shortcuts default to Command on macOS and Ctrl elsewhere", async () => {
  const {run} = preferences();
  assert.deepEqual(await readShortcuts(run, true), {
    shortcuts: {bookmarks: "Meta+B", saved: "Meta+P", closed: "Meta+R"},
    replaced: [],
  });
  assert.deepEqual(await readShortcuts(run), {
    shortcuts: {bookmarks: "Control+B", saved: "Control+P", closed: "Control+R"},
    replaced: [],
  });
});

test("an old default stored with another choice is no choice, while a chosen or cleared key stays (#92)", async () => {
  const stored = v1({bookmarks: "Alt+X", saved: "Control+Shift+1", closed: "Control+Shift+2"});
  assert.deepEqual((await readShortcuts(preferences(stored).run, true)).shortcuts, {
    bookmarks: "Alt+X",
    saved: "Meta+P",
    closed: "Meta+R",
  });
  const cleared = preferences(v1({bookmarks: "", saved: 7, closed: "Control+Shift+1"}));
  assert.deepEqual((await readShortcuts(cleared.run)).shortcuts, {
    bookmarks: "",
    saved: "Control+P",
    closed: "Control+Shift+1",
  });
});

test("a source keeps its old key when another source has its new default (#92)", async () => {
  const {run} = preferences(v1({bookmarks: "Control+R", saved: "", closed: "Control+Shift+2"}));
  assert.deepEqual(await readShortcuts(run), {
    shortcuts: {bookmarks: "Control+R", saved: "", closed: "Control+Shift+2"},
    replaced: [],
  });
});

test("a chosen key that the palette now uses for an action gives way, and is reported (#92)", async () => {
  for (const [mac, taken] of [
    [false, ["Control+X", "Control+D", "Control+E", "Control+I", "Control+Shift+M"]],
    [true, ["Meta+X", "Meta+D", "Meta+E", "Meta+I", "Shift+Meta+M", "Control+N", "Control+P"]],
  ]) {
    for (const key of taken) {
      const {run} = preferences(v1({bookmarks: "Alt+X", saved: "Control+Shift+1", closed: key}));
      const {shortcuts, replaced} = await readShortcuts(run, mac);
      assert.equal(shortcuts.closed, mac ? "Meta+R" : "Control+R", key);
      assert.equal(shortcuts.bookmarks, "Alt+X");
      assert.deepEqual(replaced, [["closed", key]]);
    }
  }
});

test("saving stores only the choices, and refuses a duplicate or a key of the palette", async () => {
  const {run, values} = preferences(v1({bookmarks: "Alt+X", saved: "", closed: ""}));
  const save = shortcuts => run(`SearchShortcuts.save(${JSON.stringify(shortcuts)}, false)`);
  await assert.rejects(save({bookmarks: "Alt+X", saved: "", closed: "Alt+X"}), /different shortcut/);
  await assert.rejects(
    save({bookmarks: "Control+Shift+M", saved: "", closed: ""}),
    /uses Ctrl\+Shift\+M for an action/,
  );
  assert.equal(values["searchShortcuts.v2"], undefined);
  await save({bookmarks: "Control+B", saved: "Control+Shift+1", closed: "Alt+X"});
  assert.deepEqual(structuredClone(values["searchShortcuts.v2"]), {saved: "Control+Shift+1", closed: "Alt+X"});
  assert.deepEqual(
    (await readShortcuts(run)).shortcuts,
    {bookmarks: "Control+B", saved: "Control+Shift+1", closed: "Alt+X"},
    "an old default chosen from now on is a choice",
  );
});

test("shortcut capture needs a modifier, ignores composition and AltGr, and uses the physical digit", () => {
  const {sandbox, run} = preferences();
  const capture = event => {
    sandbox.event = event;
    return run("shortcutFromEvent(event)");
  };
  assert.equal(capture({key: "b", ctrlKey: true}), "Control+B");
  assert.equal(capture({key: "!", code: "Digit1", ctrlKey: true, shiftKey: true}), "Control+Shift+1");
  assert.equal(capture({key: "ß", code: "KeyS", altKey: true}), "Alt+S");
  assert.equal(
    capture({key: "k", ctrlKey: true, altKey: true, shiftKey: true, metaKey: true}),
    "Control+Alt+Shift+Meta+K",
  );
  assert.equal(capture({key: "b"}), null);
  assert.equal(capture({key: "b", ctrlKey: true, isComposing: true}), null);
  assert.equal(
    capture({key: "@", code: "KeyQ", ctrlKey: true, altKey: true, getModifierState: m => m === "AltGraph"}),
    null,
  );
  // Windows reports AltGr as Ctrl+Alt.
  assert.equal(
    capture({key: "ę", code: "KeyE", ctrlKey: true, altKey: true, getModifierState: m => m === "AltGraph"}),
    null,
  );
  assert.equal(capture({key: "Control", code: "ControlLeft", ctrlKey: true}), null);
  assert.equal(capture({key: "ArrowUp", code: "ArrowUp", metaKey: true}), null);
});

function eventsPage() {
  const element = () => ({children: [], replaceChildren() {}, append() {}});
  return loadScript("events.js", {
    document: {getElementById: element, createElement: element},
    browser: {runtime: {sendMessage: async () => ({ok: true, result: []})}, storage: {onChanged: {addListener() {}}}},
    setTimeout: () => 0,
    clearTimeout: () => {},
  });
}

test("event log summaries describe single, uniform and mixed batches", async () => {
  const {sandbox, run} = eventsPage();
  await settle();
  const describe = entry => {
    sandbox.entry = entry;
    return run("eventDescription(entry)");
  };
  const move = {type: "move", context: "A", destination: "B", tabs: 1};
  const close = {type: "close", context: "A", tabs: 4};
  const reparent = {type: "reparent", context: "A"};
  const tabNote = {type: "note", context: "A", tabs: 1};
  const contextNote = {type: "note", context: "A", tabs: 0};
  assert.equal(describe({}), "Earlier action request");
  assert.equal(describe({operations: [move]}), 'Move 1 tab from "{0}" to "{1}"');
  assert.equal(describe({operations: [tabNote]}), 'Edit a tab note in "{0}"');
  assert.equal(describe({operations: [contextNote]}), 'Edit the note on "{0}"');
  assert.equal(describe({operations: [reparent, reparent, reparent]}), "3 tab parent changes");
  assert.equal(describe({operations: [close, move]}), 'Close 4 tabs in "{0}" + 1 more operation');
  assert.equal(describe({operations: [move, close, close]}), 'Move 1 tab from "{0}" to "{1}" + 2 more operations');
  assert.equal(describe({operations: [{type: "explode"}]}), "Action details unavailable");
});

test("event log names how each batch was approved", async () => {
  const {sandbox, run} = eventsPage();
  await settle();
  const approval = entry => {
    sandbox.entry = entry;
    return run("eventApproval(entry)");
  };
  assert.match(approval({approvalMode: "window", approvalScope: "all-clients"}), /all local clients/);
  assert.match(approval({approvalMode: "window"}), /an authorized client/);
  assert.match(approval({approvalMode: "unrestricted"}), /prompts disabled/);
  assert.equal(approval({approvedAt: "2026-01-01T00:00:00Z"}), "Approved once in Firefox");
  assert.match(approval({}), /unavailable for this older request/);
});

test("Markdown links escape title syntax and URL characters that would break the link", async () => {
  let clipboard;
  const {sandbox, run} = loadScript("tab-links.js", {
    navigator: {
      clipboard: {
        writeText: async text => {
          clipboard = text;
        },
      },
    },
  });
  sandbox.tabs = [
    {title: "A [tricky]\n *title* <tag>", url: "https://example.com/a b<c>\\d\n"},
    {title: "No URL", url: ""},
    {title: "Plain", url: "https://example.com/plain"},
  ];
  assert.equal(
    run("markdownLink(tabs[0])"),
    "[A \\[tricky\\] \\*title\\* \\<tag\\>](<https://example.com/a%20b%3Cc%3E%5Cd>)",
  );
  assert.equal(await run("writeTabLinks(tabs.slice(1), false)"), 1, "tabs without a URL are skipped");
  assert.equal(clipboard, "https://example.com/plain");
  assert.equal(await run("writeTabLinks(tabs, true)"), 2);
  assert.deepEqual(clipboard.split("\n"), [run("markdownLink(tabs[0])"), "[Plain](<https://example.com/plain>)"]);
});

test("the placeholder page shows the saved page and copies its original URL", async () => {
  const elements = {};
  const document = {
    title: "",
    getElementById: id => (elements[id] ??= {textContent: "", addEventListener() {}}),
  };
  const copied = [];
  const url = "file:///Users/me/notes & plans #1.pdf";
  const {run} = loadScript("placeholder.js", {
    document,
    URLSearchParams,
    location: {hash: "#" + new URLSearchParams({url, title: "Notes"})},
    navigator: {
      clipboard: {
        writeText: async text => {
          copied.push(text);
        },
      },
    },
  });
  assert.equal(document.title, "Notes");
  assert.equal(elements["placeholder-title"].textContent, "Notes");
  assert.equal(elements["placeholder-url"].textContent, url);
  await run("copyPlaceholderUrl()");
  assert.deepEqual(copied, [url]);
  assert.match(elements["placeholder-status"].textContent, /Paste/);
});
